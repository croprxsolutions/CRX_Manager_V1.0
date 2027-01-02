-- No-cost items: an admin may permanently mark a product whose cost is exactly $0 (for example
-- de-chlorinated water) so it can be quoted, ordered and invoiced with a $0 cost.
-- Contract: docs/plans/2026-12-20-zero-cost-products-and-quote-line-release-CONTRACT.md (M1-M5, Mason 2026-12-21).
--   M1 only a marked product may carry a $0 cost; an unmarked $0 or NULL cost is refused exactly as before.
--   M2 admins only.  M3 permanent: cost stays $0 and the mark cannot be removed.
--   M4/M5 a no-cost item never earns commission; until commission excludes these lines (a later change),
--   its lines must be priced at exactly $0, so their profit, and any commission on it, is always $0.
-- Only a product with no sales, purchasing or pricing history may be marked, so every line of a marked
-- product is written after the mark and no historical cost changes meaning.

-- APPLY: as ONE transaction; the guard below refuses anything else, so a failure partway leaves nothing behind.
SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE no_cost_item_products_tx ON COMMIT DROP AS SELECT pg_current_xact_id()::text AS transaction_id;
DO $tx$
BEGIN
  -- Under autocommit the ON COMMIT DROP marker is already gone here: refuse before any change.
  -- Two steps, because one expression naming a missing table fails with a raw error before this message.
  IF to_regclass('pg_temp.no_cost_item_products_tx') IS NULL THEN
    RAISE EXCEPTION 'NO_COST_ITEM_NOT_IN_TRANSACTION: apply this file as one transaction';
  ELSIF (SELECT transaction_id FROM pg_temp.no_cost_item_products_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'NO_COST_ITEM_NOT_IN_TRANSACTION: apply this file as one transaction';
  END IF;
END
$tx$;

-- 0. Preflight: every function re-emitted below must still be exactly the body this change was written
--    against (md5 of prosrc without carriage returns, read from production 2026-12-21), so no newer change is silently overwritten.
DO $preflight$
DECLARE
  v_expected jsonb := jsonb_build_object(
    '_snapshot_quote_item_cost', '3fa556289de88de0a529059b5c5a376f',
    '_enforce_below_cost_line', 'cb40039911f436c50d72e7dd54c5bdd8',
    '_convert_quote_to_order_owner_impl', 'a23bffb3f20406b045cdf23d4d5a8213',
    '_draw_down_quote_below_cost_impl_20260810', 'fce0b2dbea1bb2f845eefe10a814c223',
    '_duplicate_quote_below_cost_impl_20260810', '6f6fc3708a1cb66f50d917c7b72f42f7',
    '_restore_quote_version_owner_impl', 'f97868f93ca6a97e52b909dbbe6fdcd7',
    '_job_transfer_line_price_20270207', '0d225231da5e5adc8d21ed092796270a',
    'get_admin_cost_fields', 'd816b9c23490d7d041fad191143b8cae');
  v_name text;
  v_count integer;
  v_md5 text;
BEGIN
  FOR v_name IN SELECT jsonb_object_keys(v_expected) LOOP
    SELECT count(*), max(md5(replace(p.prosrc, chr(13), ''))) INTO v_count, v_md5
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.proname = v_name;
    IF v_count <> 1 OR v_md5 IS DISTINCT FROM v_expected ->> v_name THEN
      RAISE EXCEPTION 'NO_COST_ITEM_PREFLIGHT: % changed since this migration was written (count %, md5 %)',
        v_name, v_count, v_md5;
    END IF;
  END LOOP;
END
$preflight$;

-- 1. The mark and its record. No browser role gets a grant on these columns (cost columns are already
--    column-restricted); admins read them through get_admin_cost_fields('products').
ALTER TABLE public.products
  -- Only a product added after this change, that has never had a cost or price above $0, may become a no-cost
  -- item (Mason, 2026-12-21: "only when created new"). Every existing product is filled false; the default
  -- then turns true for products added from now on, and the guard turns it false for good at the first cost or
  -- price above $0. Such a product cannot have older history anywhere, so no table-by-table hunt is needed.
  ADD COLUMN no_cost_eligible boolean NOT NULL DEFAULT false,
  ADD COLUMN no_cost_item boolean NOT NULL DEFAULT false,
  ADD COLUMN no_cost_item_reason text,
  ADD COLUMN no_cost_item_marked_by uuid REFERENCES public.profiles(id),
  ADD COLUMN no_cost_item_marked_at timestamptz,
  ADD CONSTRAINT products_no_cost_item_cost_zero
    CHECK (NOT no_cost_item OR current_cost IS NOT DISTINCT FROM 0),
  -- Sold at $0 until commission skips these lines (M5): the stated tier prices are exactly $0 and any per-acre
  -- price or MSRP is $0 or blank, so a line priced from the product can never carry a charge.
  ADD CONSTRAINT products_no_cost_item_price_zero
    CHECK (NOT no_cost_item OR (tier1_price IS NOT DISTINCT FROM 0 AND tier2_price IS NOT DISTINCT FROM 0
                                AND tier3_price IS NOT DISTINCT FROM 0
                                AND COALESCE(tier1_price_per_acre, 0) = 0 AND COALESCE(tier2_price_per_acre, 0) = 0
                                AND COALESCE(tier3_price_per_acre, 0) = 0 AND COALESCE(msrp_cents, 0) = 0)),
  ADD CONSTRAINT products_no_cost_item_record
    CHECK (NOT no_cost_item OR (no_cost_item_reason IS NOT NULL AND no_cost_item_reason ~ '[[:alnum:]]'
                                AND no_cost_item_marked_by IS NOT NULL AND no_cost_item_marked_at IS NOT NULL));
ALTER TABLE public.products ALTER COLUMN no_cost_eligible SET DEFAULT true;

-- 2. Guard: a product starts unmarked; only mark_product_no_cost_item marks it; the mark and its record never
--    change afterwards; a marked product's cost and prices never move off $0 (readable errors before the CHECKs).
CREATE FUNCTION public._guard_product_no_cost_item()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $function$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.no_cost_eligible AND NOT OLD.no_cost_eligible THEN
    RAISE EXCEPTION 'NO_COST_ITEM_ELIGIBILITY_PERMANENT: % cannot become a no-cost item; add a new product instead', OLD.product_name
      USING ERRCODE = '42501';
  END IF;
  -- The first cost, price or MSRP above $0 ends eligibility for good, even if it is cleared later. These are all the
  -- cost and price columns products has.
  IF COALESCE(NEW.current_cost, 0) <> 0 OR COALESCE(NEW.tier1_price, 0) <> 0 OR COALESCE(NEW.tier2_price, 0) <> 0
     OR COALESCE(NEW.tier3_price, 0) <> 0 OR COALESCE(NEW.tier1_price_per_acre, 0) <> 0
     OR COALESCE(NEW.tier2_price_per_acre, 0) <> 0 OR COALESCE(NEW.tier3_price_per_acre, 0) <> 0
     OR COALESCE(NEW.msrp_cents, 0) <> 0 THEN
    NEW.no_cost_eligible := false;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.no_cost_item OR NEW.no_cost_item_reason IS NOT NULL OR NEW.no_cost_item_marked_by IS NOT NULL
       OR NEW.no_cost_item_marked_at IS NOT NULL THEN
      RAISE EXCEPTION 'NO_COST_ITEM_RPC_REQUIRED: a new product starts as a normal product; mark it as a no-cost item from its product page'
        USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.no_cost_item THEN
    IF NOT NEW.no_cost_item
       OR (NEW.no_cost_item_reason, NEW.no_cost_item_marked_by, NEW.no_cost_item_marked_at)
          IS DISTINCT FROM (OLD.no_cost_item_reason, OLD.no_cost_item_marked_by, OLD.no_cost_item_marked_at) THEN
      RAISE EXCEPTION 'NO_COST_ITEM_PERMANENT: % is a no-cost item, which cannot be undone', OLD.product_name
        USING ERRCODE = 'P0001';
    END IF;
    IF NEW.current_cost IS DISTINCT FROM 0 THEN
      RAISE EXCEPTION 'NO_COST_ITEM_COST_LOCKED: % is a no-cost item, so its cost stays $0. To sell it with a real cost, add it as a new product.', OLD.product_name
        USING ERRCODE = 'P0001';
    END IF;
    IF NEW.tier1_price IS DISTINCT FROM 0 OR NEW.tier2_price IS DISTINCT FROM 0 OR NEW.tier3_price IS DISTINCT FROM 0
       OR COALESCE(NEW.tier1_price_per_acre, 0) <> 0 OR COALESCE(NEW.tier2_price_per_acre, 0) <> 0
       OR COALESCE(NEW.tier3_price_per_acre, 0) <> 0 OR COALESCE(NEW.msrp_cents, 0) <> 0 THEN
      RAISE EXCEPTION 'NO_COST_ITEM_PRICE_LOCKED: % is a no-cost item, so it is sold at $0. To charge for it, add it as a new product.', OLD.product_name
        USING ERRCODE = 'P0001';
    END IF;
  ELSIF NEW.no_cost_item OR NEW.no_cost_item_reason IS NOT NULL OR NEW.no_cost_item_marked_by IS NOT NULL
        OR NEW.no_cost_item_marked_at IS NOT NULL THEN
    IF current_setting('app.no_cost_item_rpc', true) IS DISTINCT FROM 'on' THEN
      RAISE EXCEPTION 'NO_COST_ITEM_RPC_REQUIRED: mark a product as a no-cost item from its product page'
        USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;
ALTER FUNCTION public._guard_product_no_cost_item() OWNER TO postgres;
REVOKE ALL ON FUNCTION public._guard_product_no_cost_item() FROM PUBLIC, anon, authenticated, service_role, metabase_ro;
CREATE TRIGGER trigger_a0_guard_product_no_cost_item BEFORE INSERT OR UPDATE ON public.products
  FOR EACH ROW EXECUTE FUNCTION public._guard_product_no_cost_item();

-- 3. Internal reader. Not callable from the browser: the mark tells a product's exact cost.
CREATE FUNCTION public._is_no_cost_item(p_product_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $function$
  SELECT COALESCE((SELECT p.no_cost_item FROM public.products p WHERE p.id = p_product_id), false);
$function$;
ALTER FUNCTION public._is_no_cost_item(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public._is_no_cost_item(uuid) FROM PUBLIC, anon, authenticated, service_role, metabase_ro;

-- 3b. Every quote, order, invoice and spray-job chemical line of a marked product, on every insert and update whatever columns it
--     touches: sold at exactly $0 and recording a $0 cost. The mark is read under FOR KEY SHARE, which waits for
--     a mark in progress (it holds the product FOR UPDATE) and then reads its result, so no line can race it.
--     The refusal names only the price rule, never the mark or the cost. Fires last among the BEFORE triggers.
--     A purchase-order line of a marked product is held to a $0 cost the same way.
--     Out of scope (Mason, 2026-12-21, docs/manual/decision-log.d/2026-12-21-no-cost-item-blend-tickets-later.md):
--     blend-ticket order and invoice billing still read a $0 tier price as missing, so a blend ticket with a
--     no-cost item is refused (BLEND_TICKET_PRICE_MISSING) and nothing is billed; a follow-up teaches them.
--     The same follow-up covers Split Billing and any other billing path that refuses a no-cost item without
--     billing it (docs/manual/decision-log.d/2026-12-21-no-cost-item-split-billing-later.md).
--     Accepted (Mason, 2026-12-21, docs/manual/decision-log.d/2026-12-21-no-cost-item-rep-sees-zero-cost.md): a rep
--     may infer a no-cost item's $0 cost, since its lines save at $0 without a below-cost refusal; that is inherent
--     to selling it at $0 (M5). The mark, its record and every other cost stay admin-only.
CREATE FUNCTION public._enforce_no_cost_item_line()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $function$
DECLARE
  v_marked boolean;
BEGIN
  IF NEW.product_id IS NULL THEN RETURN NEW; END IF;
  SELECT p.no_cost_item INTO v_marked FROM public.products p WHERE p.id = NEW.product_id FOR KEY SHARE;
  IF NOT COALESCE(v_marked, false) THEN RETURN NEW; END IF;
  IF TG_TABLE_NAME = 'quote_items' THEN
    IF COALESCE(NEW.price_per_unit, 0) <> 0 OR COALESCE(NEW.price_override, 0) <> 0
       OR COALESCE(NEW.price_per_acre, 0) <> 0 OR COALESCE(NEW.total_price, 0) <> 0 THEN
      RAISE EXCEPTION 'PRICE_FIXED_AT_ZERO:%', NEW.product_id USING ERRCODE = 'P0001';
    END IF;
    IF NEW.cost_at_quote_cents IS DISTINCT FROM 0 THEN
      RAISE EXCEPTION 'COST_BASIS_REQUIRED:%', NEW.product_id;
    END IF;
    NEW.current_cost := 0;
    NEW.profit := 0;
    NEW.net_margin := 0;
  ELSIF TG_TABLE_NAME = 'order_items' THEN
    IF COALESCE(NEW.price_per_unit, 0) <> 0 OR COALESCE(NEW.total_price, 0) <> 0
       OR COALESCE(NEW.suggested_price, 0) <> 0 THEN
      RAISE EXCEPTION 'PRICE_FIXED_AT_ZERO:%', NEW.product_id USING ERRCODE = 'P0001';
    END IF;
    NEW.cost_per_unit := 0;
    NEW.cost_at_time_cents := 0;
    NEW.profit := 0;
    NEW.net_margin := 0;
  ELSIF TG_TABLE_NAME = 'invoice_items' THEN
    IF COALESCE(NEW.unit_price_cents, 0) <> 0 OR COALESCE(NEW.extended_cents, 0) <> 0
       OR COALESCE(NEW.quoted_price_cents, 0) <> 0 THEN  -- rate_per_acre is an application rate, not a price
      RAISE EXCEPTION 'PRICE_FIXED_AT_ZERO:%', NEW.product_id USING ERRCODE = 'P0001';
    END IF;
    NEW.cost_cents := 0;
  ELSIF TG_TABLE_NAME = 'job_chemicals' THEN
    -- A spray job's chemical line: no charge and no cost. A cost above $0 is refused rather than changed here,
    -- because save_job totals the job's cost from what it was sent before its lines are written (review round 5, H1).
    IF COALESCE(NEW.price_per_unit_cents, 0) <> 0 THEN
      RAISE EXCEPTION 'PRICE_FIXED_AT_ZERO:%', NEW.product_id USING ERRCODE = 'P0001';
    END IF;
    IF COALESCE(NEW.cost_per_unit_cents, 0) <> 0 OR COALESCE(NEW.catalog_cost_stock_cents, 0) <> 0 THEN
      RAISE EXCEPTION 'NO_COST_ITEM_COST_LOCKED: a no-cost item has no cost; set its cost on this job to $0.00' USING ERRCODE = 'P0001';
    END IF;
  ELSIF TG_TABLE_NAME = 'purchase_order_items' THEN
    -- Bought at a real cost, it is no longer a no-cost item: that is a new product (M3). Otherwise the purchase would
    -- record money its locked $0 cost, and every margin built on it, never shows. unit_cost_cents is generated from
    -- unit_cost. Staff who cannot enter costs never send one, so this names nothing they could not see.
    IF COALESCE(NEW.unit_cost, 0) <> 0 THEN
      RAISE EXCEPTION 'NO_COST_ITEM_COST_LOCKED: a no-cost item is always bought at $0.00. To buy it at a real cost, add a new product and order that one.' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;
ALTER FUNCTION public._enforce_no_cost_item_line() OWNER TO postgres;
REVOKE ALL ON FUNCTION public._enforce_no_cost_item_line() FROM PUBLIC, anon, authenticated, service_role, metabase_ro;
CREATE TRIGGER zzzz_crx_no_cost_item_line BEFORE INSERT OR UPDATE ON public.quote_items
  FOR EACH ROW EXECUTE FUNCTION public._enforce_no_cost_item_line();
CREATE TRIGGER zzzz_crx_no_cost_item_line BEFORE INSERT OR UPDATE ON public.order_items
  FOR EACH ROW EXECUTE FUNCTION public._enforce_no_cost_item_line();
CREATE TRIGGER zzzz_crx_no_cost_item_line BEFORE INSERT OR UPDATE ON public.invoice_items
  FOR EACH ROW EXECUTE FUNCTION public._enforce_no_cost_item_line();
CREATE TRIGGER zzzz_crx_no_cost_item_line BEFORE INSERT OR UPDATE ON public.job_chemicals
  FOR EACH ROW EXECUTE FUNCTION public._enforce_no_cost_item_line();
CREATE TRIGGER zzzz_crx_no_cost_item_line BEFORE INSERT OR UPDATE ON public.purchase_order_items
  FOR EACH ROW EXECUTE FUNCTION public._enforce_no_cost_item_line();

-- 3c. Eligibility ends for good the first time any sale, purchase, stock, job, blend, rebate, pricing-evidence or
--     approval record points at an unmarked product, even if that record is later moved or deleted (pre-staging
--     review round 7, H1). A stock count is a stock record even when it finds no difference (round 8, H2). The
--     postflight refuses the migration if a product-linked table is neither covered here nor listed there as product
--     setup, so none can be missed. Product setup itself (inventory row, supplier links, label drafts, pricing at $0) is not
--     a transaction and leaves a new product eligible.
--     A tote fill or stock split that moves stock between a no-cost item and any other product is refused: the stock
--     would lose (or gain) its inventory value (Sol, 2026-12-22). Checked after the update, which waits for a mark in
--     progress, so neither can slip past the other. The message does not name the mark: Office may split stock.
CREATE FUNCTION public._end_no_cost_eligibility()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $function$
BEGIN
  IF TG_TABLE_NAME = 'tote_fills' THEN
    UPDATE public.products SET no_cost_eligible = false, updated_at = now()
     WHERE id IN (NEW.tote_product_id, NEW.bulk_product_id) AND no_cost_eligible AND NOT no_cost_item;
    IF (SELECT count(*) FROM public.products WHERE id IN (NEW.tote_product_id, NEW.bulk_product_id) AND no_cost_item) = 1 THEN
      RAISE EXCEPTION 'TOTE_FILL_NOT_ALLOWED: stock cannot be moved between these two products. Ask an admin.' USING ERRCODE = 'P0001';
    END IF;
  ELSIF TG_TABLE_NAME = 'product_stock_splits' THEN
    UPDATE public.products SET no_cost_eligible = false, updated_at = now()
     WHERE id IN (NEW.source_product_id, NEW.target_product_id) AND no_cost_eligible AND NOT no_cost_item;
    IF (SELECT count(*) FROM public.products WHERE id IN (NEW.source_product_id, NEW.target_product_id) AND no_cost_item) = 1 THEN
      RAISE EXCEPTION 'STOCK_SPLIT_NOT_ALLOWED: stock cannot be moved between these two products. Ask an admin.' USING ERRCODE = 'P0001';
    END IF;
  ELSIF NEW.product_id IS NOT NULL THEN
    UPDATE public.products SET no_cost_eligible = false, updated_at = now()
     WHERE id = NEW.product_id AND no_cost_eligible AND NOT no_cost_item;
  END IF;
  RETURN NULL;
END;
$function$;
ALTER FUNCTION public._end_no_cost_eligibility() OWNER TO postgres;
REVOKE ALL ON FUNCTION public._end_no_cost_eligibility() FROM PUBLIC, anon, authenticated, service_role, metabase_ro;
CREATE TRIGGER zzzz_crx_end_no_cost_eligibility AFTER INSERT OR UPDATE OF product_id ON public.quote_items
  FOR EACH ROW EXECUTE FUNCTION public._end_no_cost_eligibility();
CREATE TRIGGER zzzz_crx_end_no_cost_eligibility AFTER INSERT OR UPDATE OF product_id ON public.order_items
  FOR EACH ROW EXECUTE FUNCTION public._end_no_cost_eligibility();
CREATE TRIGGER zzzz_crx_end_no_cost_eligibility AFTER INSERT OR UPDATE OF product_id ON public.invoice_items
  FOR EACH ROW EXECUTE FUNCTION public._end_no_cost_eligibility();
CREATE TRIGGER zzzz_crx_end_no_cost_eligibility AFTER INSERT OR UPDATE OF product_id ON public.delivery_items
  FOR EACH ROW EXECUTE FUNCTION public._end_no_cost_eligibility();
CREATE TRIGGER zzzz_crx_end_no_cost_eligibility AFTER INSERT OR UPDATE OF product_id ON public.return_items
  FOR EACH ROW EXECUTE FUNCTION public._end_no_cost_eligibility();
CREATE TRIGGER zzzz_crx_end_no_cost_eligibility AFTER INSERT OR UPDATE OF product_id ON public.purchase_order_items
  FOR EACH ROW EXECUTE FUNCTION public._end_no_cost_eligibility();
CREATE TRIGGER zzzz_crx_end_no_cost_eligibility AFTER INSERT OR UPDATE OF product_id ON public.receiving_records
  FOR EACH ROW EXECUTE FUNCTION public._end_no_cost_eligibility();
CREATE TRIGGER zzzz_crx_end_no_cost_eligibility AFTER INSERT OR UPDATE OF product_id ON public.blend_ticket_products
  FOR EACH ROW EXECUTE FUNCTION public._end_no_cost_eligibility();
CREATE TRIGGER zzzz_crx_end_no_cost_eligibility AFTER INSERT OR UPDATE OF product_id ON public.blend_recipe_items
  FOR EACH ROW EXECUTE FUNCTION public._end_no_cost_eligibility();
CREATE TRIGGER zzzz_crx_end_no_cost_eligibility AFTER INSERT OR UPDATE OF product_id ON public.job_chemicals
  FOR EACH ROW EXECUTE FUNCTION public._end_no_cost_eligibility();
CREATE TRIGGER zzzz_crx_end_no_cost_eligibility AFTER INSERT OR UPDATE OF product_id ON public.job_product_draws
  FOR EACH ROW EXECUTE FUNCTION public._end_no_cost_eligibility();
CREATE TRIGGER zzzz_crx_end_no_cost_eligibility AFTER INSERT OR UPDATE OF product_id ON public.quote_product_draws
  FOR EACH ROW EXECUTE FUNCTION public._end_no_cost_eligibility();
CREATE TRIGGER zzzz_crx_end_no_cost_eligibility AFTER INSERT OR UPDATE OF product_id ON public.inventory_holds
  FOR EACH ROW EXECUTE FUNCTION public._end_no_cost_eligibility();
CREATE TRIGGER zzzz_crx_end_no_cost_eligibility AFTER INSERT OR UPDATE OF product_id ON public.inventory_transactions
  FOR EACH ROW EXECUTE FUNCTION public._end_no_cost_eligibility();
CREATE TRIGGER zzzz_crx_end_no_cost_eligibility AFTER INSERT OR UPDATE OF product_id ON public.rebate_claims
  FOR EACH ROW EXECUTE FUNCTION public._end_no_cost_eligibility();
CREATE TRIGGER zzzz_crx_end_no_cost_eligibility AFTER INSERT OR UPDATE OF product_id ON public.rup_sales_records
  FOR EACH ROW EXECUTE FUNCTION public._end_no_cost_eligibility();
CREATE TRIGGER zzzz_crx_end_no_cost_eligibility AFTER INSERT OR UPDATE OF product_id ON public.application_record_lots
  FOR EACH ROW EXECUTE FUNCTION public._end_no_cost_eligibility();
CREATE TRIGGER zzzz_crx_end_no_cost_eligibility AFTER INSERT OR UPDATE OF product_id ON public.field_app_billing_lines
  FOR EACH ROW EXECUTE FUNCTION public._end_no_cost_eligibility();
CREATE TRIGGER zzzz_crx_end_no_cost_eligibility AFTER INSERT OR UPDATE OF product_id ON public.supplier_price_observations
  FOR EACH ROW EXECUTE FUNCTION public._end_no_cost_eligibility();
CREATE TRIGGER zzzz_crx_end_no_cost_eligibility AFTER INSERT OR UPDATE OF product_id ON public.supplier_price_import_rows
  FOR EACH ROW EXECUTE FUNCTION public._end_no_cost_eligibility();
CREATE TRIGGER zzzz_crx_end_no_cost_eligibility AFTER INSERT OR UPDATE OF product_id ON public.purchase_order_item_cost_changes
  FOR EACH ROW EXECUTE FUNCTION public._end_no_cost_eligibility();
CREATE TRIGGER zzzz_crx_end_no_cost_eligibility AFTER INSERT OR UPDATE OF product_id ON public.field_job_price_snapshots
  FOR EACH ROW EXECUTE FUNCTION public._end_no_cost_eligibility();
CREATE TRIGGER zzzz_crx_end_no_cost_eligibility AFTER INSERT OR UPDATE OF product_id ON public.below_cost_approvals
  FOR EACH ROW EXECUTE FUNCTION public._end_no_cost_eligibility();
CREATE TRIGGER zzzz_crx_end_no_cost_eligibility AFTER INSERT OR UPDATE OF product_id ON public.invoice_line_share_snapshots
  FOR EACH ROW EXECUTE FUNCTION public._end_no_cost_eligibility();
CREATE TRIGGER zzzz_crx_end_no_cost_eligibility AFTER INSERT OR UPDATE OF product_id ON public.quote_price_changes
  FOR EACH ROW EXECUTE FUNCTION public._end_no_cost_eligibility();
CREATE TRIGGER zzzz_crx_end_no_cost_eligibility AFTER INSERT OR UPDATE OF product_id ON public.cycle_count_items
  FOR EACH ROW EXECUTE FUNCTION public._end_no_cost_eligibility();
CREATE TRIGGER zzzz_crx_end_no_cost_eligibility AFTER INSERT OR UPDATE OF product_id ON public.delivery_remainders
  FOR EACH ROW EXECUTE FUNCTION public._end_no_cost_eligibility();
CREATE TRIGGER zzzz_crx_end_no_cost_eligibility AFTER INSERT OR UPDATE OF product_id ON public.field_load_inputs
  FOR EACH ROW EXECUTE FUNCTION public._end_no_cost_eligibility();
CREATE TRIGGER zzzz_crx_end_no_cost_eligibility AFTER INSERT OR UPDATE OF product_id ON public.rebate_programs
  FOR EACH ROW EXECUTE FUNCTION public._end_no_cost_eligibility();
CREATE TRIGGER zzzz_crx_end_no_cost_eligibility AFTER INSERT OR UPDATE OF tote_product_id, bulk_product_id ON public.tote_fills
  FOR EACH ROW EXECUTE FUNCTION public._end_no_cost_eligibility();
CREATE TRIGGER zzzz_crx_end_no_cost_eligibility AFTER INSERT OR UPDATE OF source_product_id, target_product_id ON public.product_stock_splits
  FOR EACH ROW EXECUTE FUNCTION public._end_no_cost_eligibility();

-- 4. Mark a product as a no-cost item (admin only, permanent, reason required, idempotent). The record (who, when,
--    why) lives on the product row, where the guard makes it permanent; it is not copied to the activity feed,
--    because sales reps read the feed and the mark tells a product's exact cost.
CREATE FUNCTION public.mark_product_no_cost_item(p_product_id uuid, p_reason text,
  p_idempotency_key text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  -- Any whitespace (tabs and line breaks too) is trimmed, and the reason must hold a letter or digit, so an
  -- invisible or punctuation-only one is refused (review rounds 7 and 9).
  v_reason text := NULLIF(regexp_replace(COALESCE(p_reason, ''), '^[[:space:]]+|[[:space:]]+$', '', 'g'), '');
  v_product public.products%ROWTYPE;
  v_fingerprint text;
  v_replay jsonb;
  v_result jsonb;
  v_history text;
BEGIN
  IF p_idempotency_key IS NULL OR btrim(p_idempotency_key) = '' THEN
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED' USING ERRCODE = '22023'; END IF;
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF NOT public.is_admin() THEN RAISE EXCEPTION 'NOT_AUTHORIZED: admin required' USING ERRCODE = '42501'; END IF;
  IF p_product_id IS NULL THEN RAISE EXCEPTION 'PRODUCT_NOT_FOUND' USING ERRCODE = 'P0002'; END IF;
  IF v_reason IS NULL OR v_reason !~ '[[:alnum:]]' THEN
    RAISE EXCEPTION 'NO_COST_ITEM_REASON_REQUIRED: say why this product has no cost' USING ERRCODE = '22023';
  END IF;
  -- Refused, never cut short: the reason is a permanent record.
  IF length(v_reason) > 500 THEN
    RAISE EXCEPTION 'NO_COST_ITEM_REASON_TOO_LONG: keep the reason to 500 characters or fewer' USING ERRCODE = '22023';
  END IF;
  v_fingerprint := public._replay_fingerprint_20261015(jsonb_build_object(
    'actor_id', v_actor, 'product_id', p_product_id, 'reason', v_reason));
  v_replay := public.check_idempotency_intent(p_idempotency_key, 'mark_product_no_cost_item', v_actor, v_fingerprint);
  IF v_replay IS NOT NULL THEN
    IF jsonb_typeof(v_replay->'result') IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'IDEMPOTENCY_RESULT_INVALID'; END IF;
    RETURN v_replay->'result';
  END IF;

  -- FOR UPDATE (not NO KEY UPDATE) also conflicts with the FOR KEY SHARE that every foreign-key insert takes on
  -- the product: a record pointing at it that is mid-insert is waited for and then seen by the history check
  -- below, and one that starts later waits for this mark and then sees it (pre-staging review H1).
  SELECT * INTO v_product FROM public.products WHERE id = p_product_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PRODUCT_NOT_FOUND' USING ERRCODE = 'P0002'; END IF;
  -- Still an active admin after any wait, and held so through the write: a demotion or deactivation that
  -- commits while this waits is seen here, and one that starts later waits for this mark (review H2).
  PERFORM 1 FROM public.profiles pr
   WHERE pr.id = v_actor AND pr.role = 'admin' AND pr.is_active = true
     FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_AUTHORIZED: admin required' USING ERRCODE = '42501'; END IF;

  IF NOT v_product.no_cost_item THEN
    IF v_product.current_cost IS DISTINCT FROM 0 THEN
      RAISE EXCEPTION 'NO_COST_ITEM_COST_NOT_ZERO: set % to a $0.00 cost first', v_product.product_name
        USING ERRCODE = 'P0001';
    END IF;
    IF NOT v_product.no_cost_eligible THEN
      RAISE EXCEPTION 'NO_COST_ITEM_NOT_NEW: % existed before no-cost items or has had a cost or price above $0, so it cannot become one. Add a new product for the no-cost version.', v_product.product_name
        USING ERRCODE = 'P0001';
    END IF;
    IF v_product.tier1_price IS DISTINCT FROM 0 OR v_product.tier2_price IS DISTINCT FROM 0
       OR v_product.tier3_price IS DISTINCT FROM 0
       OR COALESCE(v_product.tier1_price_per_acre, 0) <> 0 OR COALESCE(v_product.tier2_price_per_acre, 0) <> 0
       OR COALESCE(v_product.tier3_price_per_acre, 0) <> 0 THEN
      RAISE EXCEPTION 'NO_COST_ITEM_PRICE_NOT_ZERO: set all three of %''s tier prices to $0.00 first', v_product.product_name
        USING ERRCODE = 'P0001';
    END IF;
    -- Any sale, purchase, job, blend or pricing record means the product already has history whose cost
    -- would change meaning; such a product is replaced by a new one instead (contract, eligibility).
    SELECT CASE
      WHEN EXISTS (SELECT 1 FROM public.quote_items x WHERE x.product_id = p_product_id) THEN 'quote lines'
      WHEN EXISTS (SELECT 1 FROM public.quote_versions x
                    WHERE strpos(x.snapshot_data::text, p_product_id::text) > 0) THEN 'saved quote versions'
      WHEN EXISTS (SELECT 1 FROM public.quote_product_draws x WHERE x.product_id = p_product_id) THEN 'booking draws'
      WHEN EXISTS (SELECT 1 FROM public.quote_price_changes x WHERE x.product_id = p_product_id) THEN 'quote price changes'
      WHEN EXISTS (SELECT 1 FROM public.order_items x WHERE x.product_id = p_product_id) THEN 'order lines'
      WHEN EXISTS (SELECT 1 FROM public.invoice_items x WHERE x.product_id = p_product_id) THEN 'invoice lines'
      WHEN EXISTS (SELECT 1 FROM public.delivery_items x WHERE x.product_id = p_product_id) THEN 'deliveries'
      WHEN EXISTS (SELECT 1 FROM public.return_items x WHERE x.product_id = p_product_id) THEN 'returns'
      WHEN EXISTS (SELECT 1 FROM public.blend_ticket_products x WHERE x.product_id = p_product_id) THEN 'blend tickets'
      WHEN EXISTS (SELECT 1 FROM public.blend_recipe_items x WHERE x.product_id = p_product_id) THEN 'blend recipes'
      WHEN EXISTS (SELECT 1 FROM public.job_chemicals x WHERE x.product_id = p_product_id) THEN 'jobs'
      WHEN EXISTS (SELECT 1 FROM public.job_product_draws x WHERE x.product_id = p_product_id) THEN 'job draws'
      WHEN EXISTS (SELECT 1 FROM public.field_app_billing_lines x WHERE x.product_id = p_product_id) THEN 'field application bills'
      WHEN EXISTS (SELECT 1 FROM public.field_job_price_snapshots x WHERE x.product_id = p_product_id) THEN 'field job prices'
      WHEN EXISTS (SELECT 1 FROM public.purchase_order_items x WHERE x.product_id = p_product_id) THEN 'purchase orders'
      WHEN EXISTS (SELECT 1 FROM public.receiving_records x WHERE x.product_id = p_product_id) THEN 'receiving'
      WHEN EXISTS (SELECT 1 FROM public.supplier_price_observations x WHERE x.product_id = p_product_id) THEN 'supplier prices'
      WHEN EXISTS (SELECT 1 FROM public.supplier_price_import_rows x WHERE x.product_id = p_product_id) THEN 'supplier price imports'
      -- Kept when a draft purchase-order line is removed (pre-staging review round 5, H2).
      WHEN EXISTS (SELECT 1 FROM public.purchase_order_item_cost_changes x WHERE x.product_id = p_product_id) THEN 'purchase costs'
      WHEN EXISTS (SELECT 1 FROM public.rebate_claims x WHERE x.product_id = p_product_id) THEN 'rebate claims'
      WHEN EXISTS (SELECT 1 FROM public.below_cost_approvals x WHERE x.product_id = p_product_id) THEN 'below-cost approvals'
      WHEN EXISTS (SELECT 1 FROM public.invoice_line_share_snapshots x WHERE x.product_id = p_product_id) THEN 'invoice shares'
      WHEN EXISTS (SELECT 1 FROM public.inventory_holds x WHERE x.product_id = p_product_id) THEN 'reservations'
      -- A product that ever carried a real cost or price (its catalog pricing history) cannot become a no-cost
      -- item; only a product priced at $0 from the start can (pre-staging review round 2, H1).
      WHEN EXISTS (SELECT 1 FROM public.cost_history x WHERE x.product_id = p_product_id
                      AND (COALESCE(x.old_cost, 0) <> 0 OR COALESCE(x.new_cost, 0) <> 0
                           OR COALESCE(x.old_tier1_price, 0) <> 0 OR COALESCE(x.new_tier1_price, 0) <> 0
                           OR COALESCE(x.old_tier2_price, 0) <> 0 OR COALESCE(x.new_tier2_price, 0) <> 0
                           OR COALESCE(x.old_tier3_price, 0) <> 0 OR COALESCE(x.new_tier3_price, 0) <> 0))
        THEN 'a past cost or price'
      WHEN EXISTS (SELECT 1 FROM public.product_cost_basis x
                    WHERE x.product_id = p_product_id AND COALESCE(x.cost_cents, 0) <> 0) THEN 'a past selected cost'
      WHEN EXISTS (SELECT 1 FROM public.product_cost_basis_change_rows x
                    WHERE x.product_id = p_product_id AND COALESCE(x.cost_cents, 0) <> 0) THEN 'a past selected cost'
    END INTO v_history;
    IF v_history IS NOT NULL THEN
      RAISE EXCEPTION 'NO_COST_ITEM_HAS_HISTORY: % already has % recorded, so it cannot become a no-cost item. Add a new product for the no-cost version.',
        v_product.product_name, v_history USING ERRCODE = 'P0001';
    END IF;

    PERFORM set_config('app.no_cost_item_rpc', 'on', true);
    UPDATE public.products
       SET no_cost_item = true, no_cost_item_reason = v_reason,
           no_cost_item_marked_by = v_actor, no_cost_item_marked_at = now(), updated_at = now()
     WHERE id = p_product_id;
    PERFORM set_config('app.no_cost_item_rpc', '', true);
  END IF;

  SELECT jsonb_build_object('product_id', p.id, 'product_name', p.product_name, 'no_cost_item', p.no_cost_item,
                            'no_cost_item_marked_at', p.no_cost_item_marked_at)
    INTO v_result FROM public.products p WHERE p.id = p_product_id;
  PERFORM public.save_idempotency(p_idempotency_key, 'mark_product_no_cost_item', v_result);
  PERFORM public._bind_replay_receipt_20261015(p_idempotency_key, 'mark_product_no_cost_item', v_fingerprint);
  RETURN v_result;
END;
$function$;
ALTER FUNCTION public.mark_product_no_cost_item(uuid, text, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.mark_product_no_cost_item(uuid, text, text) FROM PUBLIC, anon, service_role, metabase_ro;
GRANT EXECUTE ON FUNCTION public.mark_product_no_cost_item(uuid, text, text) TO authenticated;

-- 5. Quote line cost snapshot: a no-cost item stamps (or keeps) exactly 0; anything else as before.
CREATE OR REPLACE FUNCTION public._snapshot_quote_item_cost()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  -- ANTI-FORGERY: stamp from products UNCONDITIONALLY, discarding any
  -- client-supplied value. The qitems_insert RLS policy lets a rep INSERT
  -- quote_items directly via PostgREST (delete+reinsert a line), so an
  -- IF-NULL-only fill would let them supply cost 0 and inflate margin.
  -- The single trusted exception: save_quote (SECURITY DEFINER) marks its
  -- transaction with the txn-local setting crx.quote_cost_snapshot_passthrough
  -- = '1' (set_config(..., true)) before reinserting lines; PostgREST callers
  -- have no way to set a transaction-local GUC, so only the RPC's preserved
  -- quote-time values pass through. Unknown/non-positive money is never
  -- converted into a real zero-cost basis.
  IF current_setting('crx.quote_cost_snapshot_passthrough', true) = '1'
     AND NEW.cost_at_quote_cents IS NOT NULL THEN
    IF (NEW.cost_at_quote_cents < 0 OR (NEW.cost_at_quote_cents = 0 AND NOT public._is_no_cost_item(NEW.product_id))) THEN
      RAISE EXCEPTION 'COST_BASIS_REQUIRED:%', NEW.product_id;
    END IF;
    RETURN NEW;
  END IF;
  SELECT ROUND(current_cost * 100)::bigint INTO NEW.cost_at_quote_cents
  FROM public.products WHERE id = NEW.product_id;
  IF NEW.cost_at_quote_cents IS NULL OR (NEW.cost_at_quote_cents < 0 OR (NEW.cost_at_quote_cents = 0 AND NOT public._is_no_cost_item(NEW.product_id))) THEN
    RAISE EXCEPTION 'COST_BASIS_REQUIRED:%', NEW.product_id;
  END IF;
  RETURN NEW;
END;
$$;

-- 6. One enforcement point for every quote, order and invoice product line (before every early return).
CREATE OR REPLACE FUNCTION public._enforce_below_cost_line()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_operation text := current_setting('app.crx_below_cost_operation', true);
  v_reason text := NULLIF(btrim(current_setting('app.crx_below_cost_reason', true)), '');
  v_actor uuid := auth.uid();
  v_actor_role text;
  v_product_name text;
  v_cost numeric;
  v_cost_cents bigint;
  v_price_cents bigint;
  v_quantity numeric;
  v_entity_type text;
  v_entity_id uuid;
  v_line_id uuid;
  v_product_id uuid;
  v_is_application_fee boolean;
  v_detail jsonb;
  v_grower_share boolean := false;
  v_pending jsonb;
  v_pending_key text;
  v_carried jsonb;
  v_shortfall_cents bigint;
  v_shown text;
  v_kept_cents bigint;
  v_no_cost boolean := false;
BEGIN
  -- #2617 (Mason, 2026-11-26: "Yes, refuse if changed"): a reason ending in [shown:<32 hex>] was typed for the list
  -- with that fingerprint. The marker is not part of the reason; the lines it covers are checked at commit.
  v_shown := substring(v_reason FROM '\[shown:([0-9a-f]{32})\][[:space:]]*$');
  IF v_shown IS NOT NULL THEN
    v_reason := NULLIF(btrim(regexp_replace(v_reason, '[[:space:]]*\[shown:[0-9a-f]{32}\][[:space:]]*$', '')), '');
  END IF;

  -- Pricing audit fix 1: a noted row keeps its note until it is judged at or above cost (forgotten at that RETURN
  -- below) or noted again (replaced). An exempt write (bookkeeping, a quantity cut, a restore) returns early and keeps
  -- it, so the save still asks. A row whose id changes (save_invoice restoring a kept line's saved id, #13) takes its
  -- note to the new id; an invoice product line's note takes the new quantity and its shortfall. A carried order or
  -- quote line exempted with less quantity keeps its old, larger shortfall: the prompt can only overstate.
  IF TG_OP = 'UPDATE' AND NEW.id IS DISTINCT FROM OLD.id
     AND COALESCE(current_setting('app.crx_below_cost_pending', true), '') <> '' THEN
    v_pending := current_setting('app.crx_below_cost_pending', true)::jsonb;
    v_carried := v_pending -> 'lines' -> (TG_TABLE_NAME || ':' || COALESCE(OLD.id::text, ''));
    IF v_carried IS NOT NULL THEN
      v_pending := v_pending #- ARRAY['lines', TG_TABLE_NAME || ':' || COALESCE(OLD.id::text, '')];
      v_carried := v_carried || jsonb_build_object('line_id', NEW.id);
      -- Nested so NEW's invoice columns are read only on an invoice_items row.
      IF TG_TABLE_NAME = 'invoice_items' THEN
        IF v_carried ->> 'per' = 'unit' THEN
          v_carried := v_carried || jsonb_build_object('quantity', COALESCE(NEW.quantity, 0),
            'line_shortfall_cents', round(((v_carried ->> 'locked_unit_cost_cents')::numeric
              - (v_carried ->> 'unit_price_cents')::numeric) * COALESCE(NEW.quantity, 0))::bigint);
        END IF;
      END IF;
      v_pending := jsonb_set(v_pending, ARRAY['lines', TG_TABLE_NAME || ':' || COALESCE(NEW.id::text, '')], v_carried);
      PERFORM set_config('app.crx_below_cost_pending', v_pending::text, true);
    END IF;
    v_pending := NULL;
    v_carried := NULL;
  END IF;

  -- KI-156 (Mason, 2026-11-15: "Admins and reps"): _save_field_app_invoice_impl_20260714 declares
  -- 'field_app_grower_share' around its $0 "included in grower share" line only. That line is not a
  -- below-cost sale; it is judged at the refusal below. For every other check this context counts as none.
  -- No-cost items (Mason 2026-12-21, M1-M5): a marked product's line is sold at exactly $0 (until commission
  -- excludes these lines, so it can never earn commission) and always records a $0 cost, on every write this
  -- trigger sees (its column list), including the exempt and early-return paths below. The cost read under
  -- FOR SHARE further down re-checks the price, so a line racing the mark cannot slip through. Nested per table
  -- so NEW's columns are read only on the table that has them.
  IF (to_jsonb(NEW) ->> 'product_id') IS NOT NULL
     AND public._is_no_cost_item((to_jsonb(NEW) ->> 'product_id')::uuid) THEN
    IF TG_TABLE_NAME = 'quote_items' THEN
      IF COALESCE(NEW.price_per_unit, 0) <> 0 OR COALESCE(NEW.price_override, 0) <> 0
         OR COALESCE(NEW.price_per_acre, 0) <> 0 OR COALESCE(NEW.total_price, 0) <> 0 THEN
        RAISE EXCEPTION 'PRICE_FIXED_AT_ZERO:%', NEW.product_id USING ERRCODE = 'P0001';
      END IF;
      IF NEW.cost_at_quote_cents IS DISTINCT FROM 0 THEN
        RAISE EXCEPTION 'COST_BASIS_REQUIRED:%', NEW.product_id;
      END IF;
      NEW.current_cost := 0;
      NEW.profit := 0;
      NEW.net_margin := 0;
    ELSIF TG_TABLE_NAME = 'order_items' THEN
      IF COALESCE(NEW.price_per_unit, 0) <> 0 OR COALESCE(NEW.total_price, 0) <> 0 THEN
        RAISE EXCEPTION 'PRICE_FIXED_AT_ZERO:%', NEW.product_id USING ERRCODE = 'P0001';
      END IF;
      NEW.cost_per_unit := 0;
      NEW.cost_at_time_cents := 0;
      NEW.profit := 0;
      NEW.net_margin := 0;
    ELSIF TG_TABLE_NAME = 'invoice_items' THEN
      IF COALESCE(NEW.unit_price_cents, 0) <> 0 OR COALESCE(NEW.extended_cents, 0) <> 0 THEN
        RAISE EXCEPTION 'PRICE_FIXED_AT_ZERO:%', NEW.product_id USING ERRCODE = 'P0001';
      END IF;
      NEW.cost_cents := 0;
    END IF;
  END IF;

  IF v_operation = 'field_app_grower_share' THEN
    v_grower_share := TG_TABLE_NAME = 'invoice_items' AND TG_OP = 'INSERT';
    v_operation := NULL;
  END IF;

  IF TG_TABLE_NAME = 'order_items' THEN
    -- Delivery completion and cancellation update fulfillment counters on an
    -- already-approved sale. They do not make a new pricing decision. Let
    -- context-free bookkeeping (and exposure-reducing quantity corrections)
    -- proceed, while a product/price change or quantity increase still reaches
    -- the fail-closed approval wall below.
    IF TG_OP = 'UPDATE'
       AND COALESCE(v_operation, '') = ''
       AND NEW.product_id IS NOT DISTINCT FROM OLD.product_id
       AND NEW.price_per_unit IS NOT DISTINCT FROM OLD.price_per_unit
       AND COALESCE(NEW.total_units_needed, 0)
           <= COALESCE(OLD.total_units_needed, 0) THEN
      RETURN NEW;
    END IF;
    -- Rush orders intentionally carry zero prices until price_order. They are
    -- not sales decisions yet, so defer the wall to the pricing RPC.
    IF NEW.pricing_pending = true AND NEW.price_per_unit = 0 THEN
      RETURN NEW;
    END IF;
    IF NEW.price_per_unit IS NULL
       OR NEW.price_per_unit::text IN ('NaN', 'Infinity', '-Infinity')
       OR NEW.price_per_unit <> round(NEW.price_per_unit, 2) THEN
      RAISE EXCEPTION 'INVALID_UNIT_PRICE_CENTS';
    END IF;
    v_entity_type := 'order';
    v_entity_id := NEW.order_id;
    v_line_id := NEW.id;
    v_product_id := NEW.product_id;
    v_price_cents := round(NEW.price_per_unit * 100)::bigint;
    v_quantity := NEW.total_units_needed;
    -- A1 (Mason, 2026-11-25: "An edit never re-costs a line, including the edited line. Only a new product line or a
    -- product swap takes today's cost."): an order edit that keeps a line's product keeps the cost the line was booked
    -- at, whatever the caller sent. That kept cost is the line's cost below (stored and judged, Taha 2026-11-30 Q1), so
    -- today's cost is not needed for it. Taha, 2026-12-01 (Q-B): a line with no dollar cost (0) but a valid cents
    -- snapshot keeps the snapshot, unless it is a rush line still waiting for a price (priced at today's cost, Q2).
    -- Any other missing, zero or fractional cost (old data) leaves v_kept_cents NULL: today's cost, as before. A new
    -- line, a swap, a new order, an import and price_order (Q2) take today's cost too.
    -- Desk #2805: a rush line still waiting for a price keeps no cost at all (a $0 pending line can carry a caller-written
    -- cost the stamp below never judged); it takes today's cost when it is priced (Q2).
    IF v_operation = 'update_order_items'
       AND TG_OP = 'UPDATE'
       AND NEW.product_id IS NOT DISTINCT FROM OLD.product_id
       AND NOT COALESCE(OLD.pricing_pending, false) THEN
      IF OLD.cost_per_unit > 0
         AND OLD.cost_per_unit < 'Infinity'::numeric
         AND OLD.cost_per_unit = round(OLD.cost_per_unit, 2) THEN
        v_kept_cents := round(OLD.cost_per_unit * 100)::bigint;
      ELSIF COALESCE(OLD.cost_per_unit, 0) = 0
            AND OLD.cost_at_time_cents > 0 THEN
        v_kept_cents := OLD.cost_at_time_cents;
      END IF;
    END IF;
  ELSIF TG_TABLE_NAME = 'invoice_items' THEN
    -- complete_delivery can materialize an invoice line from an already-made
    -- order pricing decision. Permit only an exact, exposure-bounded descendant
    -- of that governed order line; a caller cannot use this hatch to substitute
    -- another Product, price, cost snapshot, or larger quantity. Browser roles
    -- also have no direct INSERT privilege on invoice_items.
    -- save_invoice rebuilds a draft's lines; an order-linked line it writes back
    -- unchanged is the same descendant and is judged the same way (#13), not
    -- against today's product cost. A draft line repriced above its order price
    -- (checked against cost when it was repriced) keeps that higher price: it
    -- is less exposed below cost than the order decision it descends from.
    IF TG_OP = 'INSERT'
       AND COALESCE(v_operation, '') IN ('', 'save_invoice')
       AND NEW.order_item_id IS NOT NULL
       AND EXISTS (
         SELECT 1
         FROM public.order_items oi
         WHERE oi.id = NEW.order_item_id
           AND oi.product_id IS NOT DISTINCT FROM NEW.product_id
           AND (round(oi.price_per_unit * 100)::bigint = NEW.unit_price_cents
                OR (COALESCE(v_operation, '') = 'save_invoice'
                    AND NEW.unit_price_cents > round(oi.price_per_unit * 100)::bigint
                    -- d8/15 (Sol r1): a raise above the order price that is still under the line's cost is judged.
                    -- Final Sol HIGH 1: the line's cost here is the larger of its own and its order line's cents
                    -- snapshot, so an old $0 dollar cost cannot let a price under the real cost through.
                    AND NEW.unit_price_cents >= GREATEST(COALESCE(NEW.cost_cents, 0), COALESCE(oi.cost_at_time_cents, 0))))
           AND round(COALESCE(oi.cost_per_unit, 0) * 100)::bigint = NEW.cost_cents
           AND COALESCE(NEW.quantity, 0) >= 0
           AND COALESCE(NEW.quantity, 0) <= COALESCE(oi.total_units_needed, 0)
       ) THEN
      RETURN NEW;
    END IF;
    -- Partial delivery can reduce a draft invoice line and tote-copy updates
    -- bookkeeping only. Neither increases the approved below-cost exposure.
    -- save_invoice restores a rebuilt line's identity the same way (#13).
    IF TG_OP = 'UPDATE'
       AND COALESCE(v_operation, '') IN ('', 'save_invoice')
       AND NEW.product_id IS NOT NULL
       AND NEW.product_id IS NOT DISTINCT FROM OLD.product_id
       AND NEW.order_item_id IS NOT DISTINCT FROM OLD.order_item_id
       AND NEW.unit_price_cents IS NOT DISTINCT FROM OLD.unit_price_cents
       AND NEW.cost_cents IS NOT DISTINCT FROM OLD.cost_cents
       AND COALESCE(NEW.is_application_fee, false)
           IS NOT DISTINCT FROM COALESCE(OLD.is_application_fee, false)
       AND COALESCE(NEW.quantity, 0) <= COALESCE(OLD.quantity, 0) THEN
      RETURN NEW;
    END IF;
    -- d8/15 (Mason, 2026-11-22: "Below-cost still needs an admin"; Taha, 2026-12-01, Q1): an order-linked draft line
    -- that save_invoice writes back as its order line's product is judged against the cost it carries, the line's kept
    -- cost (the rebuild keeps it from the saved line; a caller cannot set it), as an order line is under
    -- update_order_items. That cost is the one stored and logged. Any other invoice line is judged against today's cost,
    -- as before.
    -- Final Sol HIGH 1: that cost is the larger of the line's own and its order line's cents snapshot, so an old $0
    -- dollar cost is judged against the real cost; with neither above zero, today's cost as before.
    IF v_operation = 'save_invoice' AND NEW.order_item_id IS NOT NULL AND NEW.product_id IS NOT NULL THEN
      SELECT NULLIF(GREATEST(COALESCE(NEW.cost_cents, 0), COALESCE(oi.cost_at_time_cents, 0)), 0)
        INTO v_kept_cents
        FROM public.order_items oi
       WHERE oi.id = NEW.order_item_id AND oi.product_id IS NOT DISTINCT FROM NEW.product_id;
    END IF;
    v_is_application_fee := COALESCE(NEW.is_application_fee, false);
    IF v_is_application_fee AND NEW.product_id IS NOT NULL THEN
      RAISE EXCEPTION 'APPLICATION_FEE_PRODUCT_INVALID';
    END IF;
    v_entity_type := 'invoice';
    v_entity_id := NEW.invoice_id;
    v_line_id := NEW.id;
    v_product_id := NEW.product_id;
    IF v_product_id IS NULL THEN
      -- A non-product line has no catalog row to lock, but save_invoice lets a
      -- caller supply cost_cents. Zero-cost fees/miscellaneous charges are not
      -- below cost. Positive-cost lines compare their total stored revenue to
      -- total stored cost and use quantity=1 in the approval audit so neither
      -- an application fee nor a null-product misc line can bypass the wall.
      IF COALESCE(NEW.cost_cents, 0) < 0 THEN
        RAISE EXCEPTION 'INVALID_COST';
      END IF;
      IF NEW.quantity IS NULL
         OR NEW.quantity::text IN ('NaN', 'Infinity', '-Infinity')
         OR NEW.quantity <= 0 THEN
        RAISE EXCEPTION 'INVALID_QUANTITY';
      END IF;
      IF COALESCE(NEW.cost_cents, 0) = 0 THEN
        -- Pricing audit fix 1: a zero-cost line is not below cost, so forget any earlier note of this row.
        IF COALESCE(current_setting('app.crx_below_cost_pending', true), '') <> '' THEN
          PERFORM set_config('app.crx_below_cost_pending', (current_setting('app.crx_below_cost_pending', true)::jsonb
            #- ARRAY['lines', TG_TABLE_NAME || ':' || COALESCE(NEW.id::text, '')])::text, true);
        END IF;
        RETURN NEW;
      END IF;
      v_product_name := COALESCE(
        NULLIF(btrim(NEW.description), ''),
        CASE WHEN v_is_application_fee
          THEN 'Application fee'
          ELSE 'Non-product invoice line'
        END
      );
      v_price_cents := COALESCE(
        NEW.extended_cents,
        round(COALESCE(NEW.unit_price_cents, 0) * COALESCE(NEW.quantity, 0))::bigint
      );
      v_cost_cents := CASE
        WHEN v_is_application_fee THEN NEW.cost_cents
        ELSE round(NEW.cost_cents * COALESCE(NEW.quantity, 0))::bigint
      END;
      v_quantity := 1;
    ELSE
      v_price_cents := NEW.unit_price_cents;
      v_quantity := NEW.quantity;
    END IF;
  ELSIF TG_TABLE_NAME = 'quote_items' THEN
    -- save_quote first inserts the client shape and then, in the same
    -- transaction, recomputes every line from the locked Product row. App
    -- roles cannot insert quote_items directly. Defer this private transient
    -- INSERT so the authoritative UPDATE below is the single enforcement and
    -- approval-audit point; any failure there rolls the entire save back.
    IF TG_OP = 'INSERT' AND v_operation = 'save_quote' THEN
      RETURN NEW;
    END IF;
    IF TG_OP = 'UPDATE'
       AND COALESCE(v_operation, '') = ''
       AND NEW.product_id IS NOT DISTINCT FROM OLD.product_id
       AND NEW.price_per_unit IS NOT DISTINCT FROM OLD.price_per_unit
       AND COALESCE(NEW.total_units_needed, 0)
           <= COALESCE(OLD.total_units_needed, 0) THEN
      RETURN NEW;
    END IF;
    IF NEW.price_per_unit IS NULL
       OR NEW.price_per_unit::text IN ('NaN', 'Infinity', '-Infinity')
       OR NEW.price_per_unit <> round(NEW.price_per_unit, 2) THEN
      RAISE EXCEPTION 'INVALID_UNIT_PRICE_CENTS';
    END IF;
    v_entity_type := 'quote';
    v_entity_id := NEW.quote_id;
    v_line_id := NEW.id;
    v_product_id := NEW.product_id;
    v_price_cents := round(NEW.price_per_unit * 100)::bigint;
    v_quantity := COALESCE(NEW.total_units_needed, 0);
  ELSE
    RAISE EXCEPTION 'BELOW_COST_TRIGGER_TABLE_INVALID';
  END IF;

  IF v_price_cents < 0 THEN RAISE EXCEPTION 'INVALID_PRICE'; END IF;

  IF v_product_id IS NOT NULL THEN
    -- FOR SHARE prevents products.current_cost from changing between the check
    -- and the line write, while allowing unrelated product rows to proceed.
    SELECT p.product_name, p.current_cost, p.no_cost_item
      INTO v_product_name, v_cost, v_no_cost
    FROM public.products p
    WHERE p.id = v_product_id
    FOR SHARE;

    IF NOT FOUND THEN RAISE EXCEPTION 'PRODUCT_NOT_FOUND'; END IF;
    -- Re-checked under the lock: a line that raced the mark past the unlocked read above is still held to $0.
    IF v_no_cost AND v_price_cents <> 0 THEN
      RAISE EXCEPTION 'PRICE_FIXED_AT_ZERO:%', v_product_id USING ERRCODE = 'P0001';
    END IF;
    IF v_kept_cents IS NOT NULL THEN
      -- A1: a kept order line keeps its booked cost; today's catalog cost is neither needed nor used. d8/15: so does an
      -- order-linked draft invoice line saved by save_invoice.
      v_cost_cents := v_kept_cents;
    ELSE
      IF v_cost IS NULL
         OR v_cost::text IN ('NaN', 'Infinity', '-Infinity')
         OR v_cost < 0
         OR (v_cost = 0 AND NOT v_no_cost) THEN
        RAISE EXCEPTION 'COST_BASIS_REQUIRED:%', v_product_id;
      END IF;
      IF v_cost <> round(v_cost, 2) THEN
        RAISE EXCEPTION 'COST_BASIS_CENTS_REQUIRED:%', v_product_id;
      END IF;

      v_cost_cents := round(v_cost * 100)::bigint;
    END IF;
  END IF;

  -- update_order_items previously trusted p_items.cost_per_unit, and
  -- price_order previously reused an older snapshot. Both must write the same
  -- locked current cost used by this guard, including every dependent amount.
  IF TG_TABLE_NAME = 'order_items'
     AND v_operation IN (
       'create_direct_order', 'bulk_import_order',
       'update_order_items', 'price_order'
     ) THEN
    -- A1: for a kept order line v_cost_cents is its kept cost, so both cost columns keep it (and agree).
    NEW.cost_per_unit := v_cost_cents::numeric / 100;
    NEW.cost_at_time_cents := v_cost_cents;
    -- This trigger sorts after trg_order_items_round_money, so it must preserve
    -- that canonical whole-cent invariant after replacing caller/stale cost.
    NEW.total_price := round(NEW.price_per_unit * NEW.total_units_needed, 2);
    NEW.profit := NEW.total_price
                  - round(NEW.cost_per_unit * NEW.total_units_needed, 2);
    NEW.net_margin := CASE
      WHEN NEW.price_per_unit > 0
        THEN round(((NEW.price_per_unit - NEW.cost_per_unit) / NEW.price_per_unit) * 100, 2)
      ELSE 0
    END;
    -- A1 (Taha, 2026-11-30, Q1): a kept line saved back unchanged (same product, same price, no more quantity, its
    -- booked cost kept) is not re-judged, as an order-linked invoice line saved back unchanged is not (#13). Like the
    -- other exempt writes, it keeps any note of this row. A kept line whose price drops or whose quantity rises is
    -- judged against its kept cost; a line whose missing cost was just filled with today's is judged as before.
    IF v_kept_cents IS NOT NULL
       AND NEW.price_per_unit IS NOT DISTINCT FROM OLD.price_per_unit
       AND COALESCE(NEW.total_units_needed, 0) <= COALESCE(OLD.total_units_needed, 0) THEN
      RETURN NEW;
    END IF;
  END IF;

  IF v_price_cents >= v_cost_cents THEN
    -- Pricing audit fix 1: judged at or above cost, so forget any earlier note of this row.
    IF COALESCE(current_setting('app.crx_below_cost_pending', true), '') <> '' THEN
      PERFORM set_config('app.crx_below_cost_pending', (current_setting('app.crx_below_cost_pending', true)::jsonb
        #- ARRAY['lines', TG_TABLE_NAME || ':' || COALESCE(NEW.id::text, '')])::text, true);
    END IF;
    RETURN NEW;
  END IF;

  -- KI-156: the declared $0 grower-share line (no price, no amount, not a fee, not from an order) saves for an
  -- active admin or sales rep. Nested so NEW's invoice columns are read only on an invoice_items row.
  IF v_grower_share THEN
    IF NEW.unit_price_cents = 0
       AND COALESCE(NEW.extended_cents, 0) = 0
       AND NOT COALESCE(NEW.is_application_fee, false)
       AND NEW.order_item_id IS NULL
       AND (public.is_admin() OR public.is_sales_rep()) THEN
      -- #1990 Sol (Mason, 2026-11-20: "Reps if price covers cost"): a sales rep's grower-share chemicals must be
      -- paid for by the per-acre price. The save writes this invoice's per-acre lines (no product, acres set, not a
      -- fee) before any $0 line, so these sums are the whole invoice's by its last $0 line. Earlier $0 lines are
      -- counted from their approval rows whose line still exists (a re-save deletes the old lines). An admin may
      -- save it uncovered, as before. The message never states a cost (cost is admin-only, 2026-10-15).
      -- Mason, 2026-11-21 (#2068 Sol round 3, chose "Add a cushion"): each $0 line's cost is counted as it is
      -- booked (rounded per line, as the invoice records it) plus 51 cents. The save already refuses a line whose
      -- booked cost differs from its exact cost by more than 50 cents (20270129171000), so the per-acre total then
      -- covers the chemicals' exact cost however the lines are split or rounded.
      IF NOT public.is_admin()
         AND (SELECT COALESCE(sum(a.total_shortfall_cents + 51), 0)
                FROM public.below_cost_approvals a
               WHERE a.operation = 'field_app_grower_share'
                 AND a.entity_type = 'invoice'
                 AND a.entity_id = NEW.invoice_id
                 AND EXISTS (SELECT 1 FROM public.invoice_items ii
                              WHERE ii.id = a.line_id AND ii.invoice_id = NEW.invoice_id))
             + round((v_cost_cents - v_price_cents) * v_quantity)::bigint + 51
           > (SELECT COALESCE(sum(ii.extended_cents), 0)
                FROM public.invoice_items ii
               WHERE ii.invoice_id = NEW.invoice_id
                 AND ii.product_id IS NULL
                 AND ii.acres IS NOT NULL
                 AND NOT COALESCE(ii.is_application_fee, false)
                 AND ii.order_item_id IS NULL) THEN
        RAISE EXCEPTION USING
          ERRCODE = 'P0001',
          MESSAGE = 'FIELD_APP_GROWER_SHARE_BELOW_COST: the grower''s per-acre price on this invoice does not cover the cost of the chemicals included in it, with a small allowance for rounding. Raise the per-acre price, bill the chemicals on their own lines, or ask an admin to save this invoice.';
      END IF;
      -- Mason, 2026-11-16 ("Yes, record it"): log who approved this $0 line, in this transaction.
      INSERT INTO public.below_cost_approvals (
        operation, entity_type, entity_id, line_id, product_id, actor_user_id,
        reason, unit_price_cents, locked_unit_cost_cents, quantity,
        total_shortfall_cents
      ) VALUES (
        'field_app_grower_share', v_entity_type, v_entity_id, v_line_id, v_product_id, v_actor,
        'Included in the grower''s per-acre price', v_price_cents, v_cost_cents, v_quantity,
        round((v_cost_cents - v_price_cents) * v_quantity)::bigint
      );
      RETURN NEW;
    END IF;
  END IF;

  -- Cost is admin-only (Mason, 2026-10-15). Look the caller up BEFORE the
  -- refusal detail is built: the detail travels back to the browser in the
  -- error message, so it may carry the locked cost only for an active admin.
  -- Without this, a sales rep could type a one-cent price and read the exact
  -- product cost out of BELOW_COST_ADMIN_REQUIRED.
  SELECT p.role INTO v_actor_role
  FROM public.profiles p
  WHERE p.id = v_actor
    AND p.is_active = true;

  v_detail := jsonb_build_object(
    'operation', v_operation,
    'entity_type', v_entity_type,
    'entity_id', v_entity_id,
    'line_id', v_line_id,
    'product_id', v_product_id,
    'product_name', v_product_name,
    'unit_price_cents', v_price_cents,
    'locked_unit_cost_cents', v_cost_cents
  );
  IF v_actor_role IS DISTINCT FROM 'admin' THEN
    v_detail := v_detail - 'locked_unit_cost_cents';
  END IF;

  -- There are many owner-run RPCs and triggers that can write these shared line
  -- tables. A missing context may proceed above cost, but it can never create a
  -- below-cost sale. Known customer-facing paths declare context through thin
  -- wrappers below; any missed future path fails closed here automatically.
  IF v_operation IS NULL OR v_operation = '' THEN
    RAISE EXCEPTION USING
      ERRCODE = 'P0001',
      MESSAGE = 'BELOW_COST_CONTEXT_REQUIRED:' || v_detail::text;
  END IF;

  IF v_actor_role IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION USING
      ERRCODE = 'P0001',
      MESSAGE = 'BELOW_COST_ADMIN_REQUIRED:' || v_detail::text;
  END IF;
  -- #2617: a reason with a [shown:] marker notes the line like a missing reason does (plus approved_shown, the reason
  -- and the approver) and logs nothing yet: at commit, _raise_below_cost_reason_list compares the surviving lines with
  -- what the prompt showed and logs their approvals only if they match. A reason without a marker (the screen deployed
  -- before #2617) notes nothing and logs the approval here, as before.
  IF v_reason IS NULL OR v_shown IS NOT NULL THEN
    -- Pricing audit fix 1 (Mason, 2026-11-25): instead of stopping at this first line, note it and
    -- let the save write on. _raise_below_cost_reason_list (a deferred trigger) then refuses the
    -- save ONCE, after the RPC returns, listing every below-cost line it wrote; the whole save rolls
    -- back as before. Only an active admin reaches this branch, so the noted detail may carry cost.
    -- A line written twice in one save is noted once, with its latest values (this note replaces the
    -- earlier one). The shortfall is the approval log's formula; a missing quantity counts as 0.
    v_shortfall_cents := round((v_cost_cents - v_price_cents) * COALESCE(v_quantity, 0))::bigint;
    v_pending := COALESCE(
      NULLIF(current_setting('app.crx_below_cost_pending', true), '')::jsonb,
      '{"seq": 0, "lines": {}}'::jsonb);
    v_pending_key := TG_TABLE_NAME || ':' || COALESCE(v_line_id::text, '');
    v_pending := jsonb_set(v_pending, ARRAY['lines', v_pending_key], v_detail || jsonb_build_object(
      'quantity', COALESCE(v_quantity, 0),
      'line_shortfall_cents', v_shortfall_cents,
      'per', CASE WHEN TG_TABLE_NAME = 'invoice_items' AND v_product_id IS NULL THEN 'line' ELSE 'unit' END,
      'order_item_id', to_jsonb(NEW) -> 'order_item_id',
      'approved_shown', CASE WHEN v_reason IS NULL THEN NULL ELSE v_shown END,
      'approved_reason', left(v_reason, 1000),
      'approved_by', v_actor,
      'seq', (v_pending ->> 'seq')::bigint));
    v_pending := jsonb_set(v_pending, '{seq}', to_jsonb((v_pending ->> 'seq')::bigint + 1));
    PERFORM set_config('app.crx_below_cost_pending', v_pending::text, true);
    -- #2617: a marked approval is logged at commit, for the lines that survive the save, only if they match.
    RETURN NEW;
  END IF;

  INSERT INTO public.below_cost_approvals (
    operation, entity_type, entity_id, line_id, product_id, actor_user_id,
    reason, unit_price_cents, locked_unit_cost_cents, quantity,
    total_shortfall_cents
  ) VALUES (
    v_operation, v_entity_type, v_entity_id, v_line_id, v_product_id, v_actor,
    left(v_reason, 1000), v_price_cents, v_cost_cents, v_quantity,
    round((v_cost_cents - v_price_cents) * v_quantity)::bigint
  );

  RETURN NEW;
END;
$function$;

-- 7. Convert: a no-cost item's quote line carries a valid $0 cost.
CREATE OR REPLACE FUNCTION public._convert_quote_to_order_owner_impl(p_quote_id uuid, p_performed_by uuid DEFAULT NULL::uuid, p_idempotency_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid; v_actor_role text;
  v_quote record; v_order_number text; v_order_id uuid; v_item record;
  v_customer record; v_inv record; v_shortfalls text[] := '{}'; v_net_position numeric;
  v_result jsonb; v_existing jsonb;
  v_has_draws boolean; v_fully_drawn boolean;
  v_canonical_profit numeric; -- retained from live 20260810150000 DELTA-A
BEGIN
  PERFORM set_config('crx.chicago_date_cutover', '20260905200400', true);
  v_actor := auth.uid();
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF p_performed_by IS NOT NULL AND p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH';
  END IF;

  SELECT role INTO v_actor_role
  FROM profiles WHERE id = v_actor AND is_active = true;
  IF v_actor_role IS NULL OR v_actor_role NOT IN ('admin', 'sales_rep') THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE';
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    v_existing := check_idempotency(p_idempotency_key, 'convert_quote_to_order');
    IF v_existing IS NOT NULL THEN RETURN v_existing; END IF;
  END IF;

  SELECT * INTO v_quote FROM quotes WHERE id = p_quote_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Quote not found'; END IF;

  -- Draws guard FIRST and status-independent (2026-06-10 BLOCKER fix): the UI
  -- may have pre-flipped status to 'accepted' before calling this RPC, so the
  -- guard can never key off status. A booking with an undrawn balance is
  -- never whole-convertible; a fully-drawn booking is never re-bookable.
  SELECT EXISTS (
    SELECT 1 FROM quote_product_draws
    WHERE quote_id = p_quote_id AND quantity_drawn > 0
  )
  -- LAYER2<<< job reservations count as draws too (§6.5): a job that reserved
  -- booking units makes this a partially-drawn booking — whole conversion would
  -- re-order units a job already holds/bills.
  OR EXISTS (
    SELECT 1 FROM job_product_draws
    WHERE quote_id = p_quote_id AND quantity_drawn > 0
  )
  -- >>>LAYER2
  INTO v_has_draws;
  IF v_has_draws THEN
    -- ORDER draws only (see header): job draws never satisfy 'fully drawn'.
    SELECT COALESCE(bool_and(COALESCE(d.quantity_drawn, 0) >= b.booked), true) INTO v_fully_drawn
    FROM (
      SELECT product_id, SUM(COALESCE(total_units_needed, 0)) AS booked
      FROM quote_items WHERE quote_id = p_quote_id
      GROUP BY product_id
    ) b
    LEFT JOIN quote_product_draws d
      ON d.quote_id = p_quote_id AND d.product_id = b.product_id
    WHERE b.booked > 0;
    IF NOT v_fully_drawn THEN
      RAISE EXCEPTION 'BOOKING_PARTIALLY_DRAWN: this quote has partial draw-downs — draw the remaining balance from the booking instead';
    END IF;
    -- Fully ORDER-drawn: every booked unit is already on an order. Surface the
    -- most recent draw order; never create another.
    SELECT id INTO v_order_id FROM orders WHERE quote_id = p_quote_id LIMIT 1;
    -- LAYER2<<< defensive (Codex): the order-only fully-drawn check is vacuously
    -- TRUE when the booked-rows set is empty (e.g. a job-drawn product was
    -- dropped from quote_items). Never return a null-order 'already_converted'
    -- the caller force-uses (result.order_id!) — treat as an unresolved booking.
    IF v_order_id IS NULL THEN
      RAISE EXCEPTION 'BOOKING_PARTIALLY_DRAWN: this booking has no order to convert (reservations exist) — review the booking''s jobs and draws';
    END IF;
    -- >>>LAYER2
    v_result := jsonb_build_object('status', 'already_converted', 'order_id', v_order_id);
    IF p_idempotency_key IS NOT NULL THEN
      PERFORM save_idempotency(p_idempotency_key, 'convert_quote_to_order', v_result);
    END IF;
    RETURN v_result;
  END IF;

  IF v_quote.status = 'accepted' THEN
    SELECT id INTO v_order_id FROM orders WHERE quote_id = p_quote_id LIMIT 1;
    IF v_order_id IS NOT NULL THEN
      v_result := jsonb_build_object('status', 'already_converted', 'order_id', v_order_id);
      IF p_idempotency_key IS NOT NULL THEN
        PERFORM save_idempotency(p_idempotency_key, 'convert_quote_to_order', v_result);
      END IF;
      RETURN v_result;
    END IF;
  END IF;

  IF v_quote.status NOT IN ('sent', 'revised', 'accepted') THEN
    RAISE EXCEPTION 'BOOKING_CLOSED: cannot convert a % quote', v_quote.status;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM quote_items qi
    WHERE qi.quote_id = p_quote_id
      AND qi.product_id IS NOT NULL
      AND COALESCE(qi.total_units_needed, 0) > 0
      AND (qi.cost_at_quote_cents IS NULL OR (qi.cost_at_quote_cents < 0 OR (qi.cost_at_quote_cents = 0 AND NOT public._is_no_cost_item(qi.product_id))))
  ) THEN
    RAISE EXCEPTION 'COST_BASIS_REQUIRED: every converted quote line needs a validated positive quote-time cost';
  END IF;

  SELECT * INTO v_customer FROM customers WHERE id = v_quote.customer_id;

  FOR v_item IN
    SELECT qi.product_id, p.product_name, SUM(COALESCE(qi.total_units_needed, 0)) AS qty_needed
    FROM quote_items qi JOIN products p ON p.id = qi.product_id
    WHERE qi.quote_id = p_quote_id AND qi.product_id IS NOT NULL
      AND COALESCE(qi.total_units_needed, 0) > 0
    GROUP BY qi.product_id, p.product_name
  LOOP
    SELECT * INTO v_inv FROM inventory
    WHERE product_id = v_item.product_id AND location = 'Main Warehouse' FOR UPDATE;
    IF NOT FOUND THEN
      v_shortfalls := array_append(v_shortfalls,
        v_item.product_name || ': need ' || v_item.qty_needed || ', net position is 0 (no inventory record)');
    ELSE
      v_net_position := v_inv.quantity_available - v_inv.quantity_prebooked + COALESCE(v_inv.quantity_on_order, 0);
      IF v_net_position < v_item.qty_needed THEN
        v_shortfalls := array_append(v_shortfalls,
          v_item.product_name || ': need ' || v_item.qty_needed ||
          ', net position is ' || GREATEST(v_net_position, 0) ||
          ' (on floor: ' || (v_inv.quantity_available - v_inv.quantity_prebooked) ||
          ', on order: ' || COALESCE(v_inv.quantity_on_order, 0) || ')');
      END IF;
    END IF;
  END LOOP;

  SET LOCAL app.admin_override = 'true';
  UPDATE quotes SET status = 'accepted', updated_at = now() WHERE id = p_quote_id;
  UPDATE inventory_holds SET is_active = false, updated_at = now()
  WHERE source_id = p_quote_id AND is_active = true;

  v_order_number := generate_order_number();

  INSERT INTO orders (order_number, quote_id, customer_id, status, commission_split,
    total_price, total_cost, total_profit, total_margin_pct, order_date, program_notes)
  VALUES (v_order_number, p_quote_id, v_quote.customer_id, 'confirmed',
    -- Retain live 20260810150000 DELTA-E. The constraints validate this INSERT
    -- before order-item triggers replace the header from canonical line money.
    v_quote.commission_split,
    ROUND(COALESCE(v_quote.total_price, 0), 2),
    ROUND(COALESCE(v_quote.total_cost, 0), 2),
    ROUND(COALESCE(v_quote.total_profit, 0), 2),
    v_quote.total_margin_pct, (now() AT TIME ZONE 'America/Chicago')::date,
    (SELECT string_agg(qs.section_name || ': ' || qs.section_header_notes, E'\n')
     FROM quote_sections qs WHERE qs.quote_id = p_quote_id
       AND qs.section_header_notes IS NOT NULL AND qs.section_header_notes <> ''))
  RETURNING id INTO v_order_id;

  INSERT INTO order_items (order_id, product_id, quote_item_id, section_name, product_name,
    price_per_unit, cost_per_unit, actual_rate, rate_unit, acres,
    total_units_needed, unit_size, total_price, profit, net_margin,
    quantity_delivered, quantity_remaining, notes,
    cost_at_time_cents -- SNAPSHOT
    )
  SELECT v_order_id, qi.product_id, qi.id, qs.section_name, p.product_name,
    qi.price_per_unit, qi.cost_at_quote_cents::numeric / 100, qi.actual_rate, qi.rate_unit, qi.acres,
    COALESCE(qi.total_units_needed, 0), qi.unit_size,
    qi.total_price, qi.profit, qi.net_margin,
    0, COALESCE(qi.total_units_needed, 0), qi.notes,
    -- SNAPSHOT: carry the QUOTE-time cost into the order's own snapshot.
    -- Without it the order line inserts with a NULL cost_at_time_cents and
    -- trg_snapshot_order_item_cost stamps TODAY's catalog cost, so a quote
    -- converted after a cost change reports one profit through the snapshot
    -- reports and a different one through the order header, line profit and
    -- commissions -- all of which follow qi.current_cost. Supplying the value
    -- is honored because that trigger only fills when the caller left it NULL.
    --
    qi.cost_at_quote_cents
  FROM quote_items qi
  JOIN quote_sections qs ON qs.id = qi.section_id
  JOIN products p ON p.id = qi.product_id
  WHERE qi.quote_id = p_quote_id AND qi.product_id IS NOT NULL;

  INSERT INTO quote_product_draws (quote_id, product_id, quantity_drawn)
  SELECT qi.quote_id, qi.product_id, SUM(COALESCE(qi.total_units_needed, 0))
  FROM quote_items qi
  WHERE qi.quote_id = p_quote_id AND qi.product_id IS NOT NULL
  GROUP BY qi.quote_id, qi.product_id
  HAVING SUM(COALESCE(qi.total_units_needed, 0)) > 0
  ON CONFLICT (quote_id, product_id)
  DO UPDATE SET quantity_drawn = EXCLUDED.quantity_drawn, updated_at = now();

  FOR v_item IN
    SELECT oi.product_id, oi.total_units_needed, oi.unit_size FROM order_items oi
    WHERE oi.order_id = v_order_id AND oi.product_id IS NOT NULL AND oi.total_units_needed > 0
  LOOP
    UPDATE inventory SET quantity_prebooked = quantity_prebooked + v_item.total_units_needed,
      updated_at = now()
    WHERE product_id = v_item.product_id AND location = 'Main Warehouse';
    IF NOT FOUND THEN
      INSERT INTO inventory (product_id, location, quantity_available, quantity_prebooked, quantity_on_order, unit_size)
      VALUES (v_item.product_id, 'Main Warehouse', 0, v_item.total_units_needed, 0, v_item.unit_size);
    END IF;
    INSERT INTO inventory_transactions (product_id, transaction_type, quantity, to_location,
      order_id, performed_by, notes)
    VALUES (v_item.product_id, 'booked', v_item.total_units_needed, 'Main Warehouse',
      v_order_id, v_actor, 'Pre-booked for order ' || v_order_number);
  END LOOP;

  -- Retain live 20260810150000 DELTA-A: item triggers have now settled the
  -- canonical order header, so commissions must mint from that value rather
  -- than the quote's cached profit.
  SELECT ROUND(COALESCE(o.total_profit, 0), 2)
    INTO v_canonical_profit
    FROM orders o
   WHERE o.id = v_order_id;

  PERFORM _insert_commissions_for_order(
    v_order_id, v_quote.customer_id, v_canonical_profit,
    v_quote.commission_split, (now() AT TIME ZONE 'America/Chicago')::date
  );

  INSERT INTO financial_audit_log (operation_type, entity_type, entity_id, actor_role, new_values, total_impact_cents, description)
  VALUES (
    'quote_converted', 'order', v_order_id, v_actor_role,
    jsonb_build_object(
      'quote_id', p_quote_id,
      'quote_number', v_quote.quote_number,
      'order_number', v_order_number,
      'customer_id', v_quote.customer_id,
      'customer_name', COALESCE(v_customer.farm_name, 'unknown'),
      'total_price_dollars', v_quote.total_price,
      'inventory_warnings', to_jsonb(v_shortfalls)
    ),
    ROUND(v_quote.total_price * 100)::bigint,
    'Converted quote ' || v_quote.quote_number || ' to order ' || v_order_number ||
      ' for ' || COALESCE(v_customer.farm_name, 'customer') ||
      CASE WHEN array_length(v_shortfalls, 1) > 0
        THEN ' (inventory shortfalls: ' || array_to_string(v_shortfalls, '; ') || ')'
        ELSE '' END
  );

  INSERT INTO activity_feed (event_type, description, performed_by,
    related_entity_type, related_entity_id, customer_id)
  VALUES ('order_created',
    'Order ' || v_order_number || ' created from quote ' || v_quote.quote_number ||
    ' for ' || COALESCE(v_customer.farm_name, 'customer') ||
    CASE WHEN array_length(v_shortfalls, 1) > 0
      THEN ' (inventory warnings: ' || array_to_string(v_shortfalls, '; ') || ')'
      ELSE '' END,
    v_actor, 'order', v_order_id, v_quote.customer_id);

  v_result := jsonb_build_object('status', 'created', 'order_id', v_order_id,
    'order_number', v_order_number, 'warnings', to_jsonb(v_shortfalls));

  IF p_idempotency_key IS NOT NULL THEN
    PERFORM save_idempotency(p_idempotency_key, 'convert_quote_to_order', v_result);
  END IF;

  RETURN v_result;
END;
$function$;

-- 8. Draw-down: same.
CREATE OR REPLACE FUNCTION public._draw_down_quote_below_cost_impl_20260810(p_quote_id uuid, p_draws jsonb, p_performed_by uuid DEFAULT NULL::uuid, p_idempotency_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid;
  v_actor_role text;
  v_quote record;
  v_customer record;
  v_draw jsonb;
  v_product_id uuid;
  v_product_name text;
  v_qty numeric;
  v_booked numeric;
  v_drawn numeric;
  v_remaining numeric;
  v_total_acres numeric;
  v_unit_size text;
  v_inv record;
  v_net_position numeric;
  v_order_id uuid;
  v_order_number text;
  v_total_price numeric := 0;
  v_total_cost numeric := 0;
  v_total_profit numeric;
  v_total_margin_pct numeric;
  v_line_total numeric;
  v_line_cost numeric;
  v_shortfalls text[] := '{}';
  v_lines jsonb := '[]'::jsonb;
  v_hold record;
  v_to_consume numeric;
  v_fully_drawn boolean;
  v_line_count integer := 0;
  v_result jsonb;
  v_existing jsonb;
  -- LAYER2<<< job reservations consumed against this quote (§6.5)
  v_job_drawn numeric;
  -- >>>LAYER2
  -- TIERSPLIT<<< one order line per booked price tier (replaces the weighted
  -- average that could not be expressed in whole cents)
  v_tier record;
  v_tier_units numeric;
  v_tier_cost_unit numeric;
  v_tier_acres numeric;
  v_unmatched numeric;
  v_over numeric := 0;
  v_tier_count integer;
  v_skip numeric;
  v_take numeric;
  v_alloc_left numeric;
  -- OVER-DRAW (20261029110000)
  v_extra numeric;
  v_extra_choice text;
  v_extra_price numeric;
  v_extra_cost numeric;
  v_extra_net numeric;
  v_extra_order_id uuid;
  v_extra_order_number text;
  v_extra_total_price numeric := 0;
  v_extra_total_cost numeric := 0;
  v_extra_profit numeric;
  v_extra_lines jsonb := '[]'::jsonb;
  -- >>>TIERSPLIT
BEGIN
  PERFORM set_config('crx.chicago_date_cutover', '20260905200400', true);
  v_actor := auth.uid();
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF p_performed_by IS NOT NULL AND p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH';
  END IF;

  SELECT role INTO v_actor_role
  FROM profiles WHERE id = v_actor AND is_active = true;
  IF v_actor_role IS NULL OR v_actor_role NOT IN ('admin', 'sales_rep') THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE';
  END IF;

  -- Lock the quote: serializes concurrent draws on the same booking.
  --
  -- deleted_at IS NULL is REQUIRED here (adversarial review 2026-08-16,
  -- CRX-RLS-001). Quotes are soft-deleted by stamping deleted_at only --
  -- src/pages/Quotes.tsx leaves status untouched -- so a deleted booking still
  -- reads as 'sent' and would sail past the BOOKING_CLOSED guard below. Without
  -- this predicate a deleted booking stays drawable by anyone holding its id,
  -- minting order lines, commissions, inventory reservations and ledger rows
  -- against a booking the business considers gone. The pre-existing body
  -- (20260702172000) omitted it; this migration closes that hole.
  --
  -- Cross-representative access is DELIBERATE, not an oversight: any active
  -- admin or sales_rep may draw any booking (owner decision, re-confirmed
  -- 2026-08-16), so reps can cover for one another. Do not add a created_by or
  -- customer-assignment predicate here without a fresh owner decision.
  SELECT * INTO v_quote
  FROM quotes
  WHERE id = p_quote_id AND deleted_at IS NULL
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Quote not found'; END IF;

  -- Idempotency check AFTER the lock (2026-06-10 HIGH fix): the row lock
  -- serializes same-key duplicates so the non-atomic check/save pair cannot
  -- both pass. Kept BEFORE the status guard so a retry of the final draw
  -- (which flips status to 'accepted') returns the cached result rather than
  -- BOOKING_CLOSED.
  IF p_idempotency_key IS NOT NULL THEN
    v_existing := check_idempotency(p_idempotency_key, 'draw_down_quote');
    IF v_existing IS NOT NULL THEN RETURN v_existing; END IF;
  END IF;

  IF v_quote.status NOT IN ('sent', 'revised') THEN
    RAISE EXCEPTION 'BOOKING_CLOSED: quote % is % — only sent or revised quotes can be drawn down', v_quote.quote_number, v_quote.status;
  END IF;

  IF p_draws IS NULL OR jsonb_typeof(p_draws) <> 'array' OR jsonb_array_length(p_draws) = 0 THEN
    RAISE EXCEPTION 'EMPTY_DRAW: no draw lines supplied';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_draws) d
    WHERE (d->>'product_id') IS NOT NULL AND COALESCE((d->>'quantity')::numeric, 0) > 0
  ) THEN
    RAISE EXCEPTION 'EMPTY_DRAW: no draw lines supplied';
  END IF;

  SELECT * INTO v_customer FROM customers WHERE id = v_quote.customer_id;

  v_order_number := generate_order_number();
  INSERT INTO orders (order_number, quote_id, customer_id, status, commission_split,
    total_price, total_cost, total_profit, total_margin_pct, order_date, program_notes)
  VALUES (v_order_number, p_quote_id, v_quote.customer_id, 'confirmed',
    v_quote.commission_split, 0, 0, 0, 0, (now() AT TIME ZONE 'America/Chicago')::date,
    (SELECT string_agg(qs.section_name || ': ' || qs.section_header_notes, E'\n')
     FROM quote_sections qs WHERE qs.quote_id = p_quote_id
       AND qs.section_header_notes IS NOT NULL AND qs.section_header_notes <> ''))
  RETURNING id INTO v_order_id;
  -- A3<<< mark this order as a booking draw so void_order/cancel_order know
  -- to reverse the quote_product_draws ledger (20260610190000). Kept as a
  -- separate statement (not folded into the INSERT) so the body above stays
  -- byte-identical to the live baseline.
  UPDATE orders SET booking_draw = true WHERE id = v_order_id;
  -- >>>A3

  FOR v_draw IN SELECT * FROM jsonb_array_elements(p_draws) LOOP
    v_product_id := (v_draw->>'product_id')::uuid;
    v_qty := COALESCE((v_draw->>'quantity')::numeric, 0);
    IF v_product_id IS NULL OR v_qty <= 0 THEN CONTINUE; END IF;

    IF EXISTS (
      SELECT 1
      FROM quote_items qi
      WHERE qi.quote_id = p_quote_id
        AND qi.product_id = v_product_id
        AND COALESCE(qi.total_units_needed, 0) > 0
        AND (qi.cost_at_quote_cents IS NULL OR (qi.cost_at_quote_cents < 0 OR (qi.cost_at_quote_cents = 0 AND NOT public._is_no_cost_item(qi.product_id))))
    ) THEN
      RAISE EXCEPTION 'COST_BASIS_REQUIRED:%', v_product_id;
    END IF;

    -- TIERSPLIT / CRX-MONEY-002: refuse a draw whose booking carries a negative
    -- or non-finite quantity for this product.
    --
    -- v_booked below sums EVERY quote line for the product, negatives included,
    -- while the tier pool further down takes only lines with
    -- total_units_needed > 0. The averaging code this replaces read one
    -- weighted price over the same negative-inclusive set, so a negative line
    -- pulled the billed price DOWN. The split cannot do that, because a
    -- negative line has no tier to be billed at. A booking of 100 units at
    -- 2.00 and -50 units at 4.00 is worth nothing and still reports 50 units
    -- drawable: the old code billed those 50 at the 0.00 average, while the
    -- split would take all 50 from the 2.00 tier and invoice 100.00 against a
    -- booking worth 0.00. The conservation assertion cannot catch it -- the
    -- excluded negative line makes the tier pool LARGER than the balance, never
    -- smaller, and that assertion only fires when the pool is too small.
    --
    -- Nothing legitimate writes a negative: every quantity is either entered as
    -- a count or computed as acres x rate. Verified read-only against
    -- production on 2026-08-16 that no quote line holds a negative or
    -- non-finite quantity, and the CHECK added at the end of this migration
    -- makes that permanent. This body still refuses rather than trusting the
    -- constraint, because a constraint can be dropped and this path prices
    -- customer money.
    --
    -- NaN is caught by the finiteness half rather than the sign half:
    -- PostgreSQL orders NaN above every number, so NaN >= 0 is TRUE and only
    -- NaN < 'Infinity' rejects it. (Codex adversarial review 2026-08-16.)
    IF EXISTS (
      SELECT 1
      FROM quote_items qi
      WHERE qi.quote_id = p_quote_id
        AND qi.product_id = v_product_id
        AND qi.total_units_needed IS NOT NULL
        AND NOT (qi.total_units_needed >= 0 AND qi.total_units_needed < 'Infinity'::numeric)
    ) THEN
      RAISE EXCEPTION
        'BOOKING_QUANTITY_INVALID: % is booked on this quote with a negative or non-finite quantity, so the booking has no honest value to draw against; correct the quote first',
        COALESCE((SELECT product_name FROM products WHERE id = v_product_id), v_product_id::text);
    END IF;

    -- Per-product booking balance (locked quote => stable within this txn).
    -- TIERSPLIT: the weighted-average price and cost that used to be computed
    -- here are gone. They were the whole defect: an average of whole-cent tier
    -- prices is generally NOT a whole-cent price, and neither rounding it nor
    -- carrying it forward is safe. Per-tier figures are read below instead.
    SELECT
      SUM(COALESCE(qi.total_units_needed, 0)),
      SUM(COALESCE(qi.acres, 0)),
      MIN(qi.unit_size)
    INTO v_booked, v_total_acres, v_unit_size
    FROM quote_items qi
    WHERE qi.quote_id = p_quote_id AND qi.product_id = v_product_id;

    SELECT product_name INTO v_product_name FROM products WHERE id = v_product_id;

    IF v_booked IS NULL OR v_booked <= 0 THEN
      RAISE EXCEPTION 'BOOKING_OVERDRAWN: % is not booked on this quote', COALESCE(v_product_name, v_product_id::text);
    END IF;

    -- TIERSPLIT: a booked line with no price has no tier to be drawn at. The
    -- old averaging code silently skipped such a line inside SUM() and spread
    -- its quantity across the other tiers' prices; the split would instead
    -- write an order line with a NULL unit price, whose total_price and profit
    -- both come out NULL and quietly poison the order header. Refuse the draw
    -- with a specific error naming the product so the quote can be corrected.
    -- A zero price is deliberately still allowed: free goods are a real thing
    -- and the below-cost approval gate is the control for that, not this check.
    --
    -- UNREACHABLE TODAY, kept deliberately (drift review 2026-08-16, L1 /
    -- RLS review N1): quote_items.price_per_unit is NOT NULL live, so this
    -- cannot fire against the current schema. Read the paragraph above as the
    -- reason this guard exists, not as a description of a live failure mode.
    -- It is a cheap fail-closed backstop if that NOT NULL is ever relaxed --
    -- unlike the cost half of the tier key, which IS nullable today and does
    -- get a live guard (COST_BASIS_REQUIRED, just below).
    IF EXISTS (
      SELECT 1
      FROM quote_items qi
      WHERE qi.quote_id = p_quote_id
        AND qi.product_id = v_product_id
        AND COALESCE(qi.total_units_needed, 0) > 0
        AND qi.price_per_unit IS NULL
    ) THEN
      RAISE EXCEPTION
        'BOOKED_PRICE_REQUIRED: % has a booked line with no unit price; set a price on the quote before drawing it down',
        COALESCE(v_product_name, v_product_id::text);
    END IF;

    SELECT quantity_drawn INTO v_drawn
    FROM quote_product_draws
    WHERE quote_id = p_quote_id AND product_id = v_product_id;
    v_drawn := COALESCE(v_drawn, 0);
    -- LAYER2<<< job reservations also consume the booking (§6.5): subtract live
    -- job draws so demand a job already reserved can't be re-drawn to an order
    -- (no double-fulfilment via transfer_job_to_invoice + a later order draw).
    SELECT COALESCE(SUM(quantity_drawn), 0) INTO v_job_drawn
    FROM job_product_draws
    WHERE quote_id = p_quote_id AND product_id = v_product_id;
    v_remaining := GREATEST(v_booked - v_drawn - v_job_drawn, 0);
    -- OVER-DRAW (20261029110000, Mason 2026-10-26/27): a customer may take more than is left on
    -- the booking once the rep has chosen the price for the extra: 'today' (the screen's default)
    -- or 'booked'. Everything below draws only what is left, exactly as before; the extra is
    -- written after it as an ordinary order (not a booking draw), so the booking ledger, tier
    -- attribution, voids, cancels and settlement never see more than was booked. With no choice
    -- the request is refused as before. A booking with nothing left is still refused.
    v_extra := 0;
    v_extra_choice := v_draw ->> 'extra_price';
    IF v_extra_choice IS NOT NULL AND v_extra_choice NOT IN ('today', 'booked') THEN
      RAISE EXCEPTION 'DRAW_EXTRA_PRICE_INVALID: extra_price must be today or booked';
    END IF;
    IF v_qty > v_remaining AND v_remaining > 0 AND v_extra_choice IS NOT NULL THEN
      v_extra := v_qty - v_remaining;
      v_qty := v_remaining;
    END IF;
    IF v_qty > v_remaining THEN
      RAISE EXCEPTION 'BOOKING_OVERDRAWN: %: requested %, only % remaining (booked %, already drawn %)',
        COALESCE(v_product_name, v_product_id::text), v_qty, v_remaining, v_booked, (v_drawn + v_job_drawn);
    END IF;
    -- >>>LAYER2  (baseline: v_remaining := GREATEST(v_booked - v_drawn, 0); and
    -- the message's last arg was v_drawn — text is unchanged, only the value.)

    -- TIERSPLIT<<< emit one order line per booked price tier.
    -- Acres are NOT prorated from a whole-draw figure any more. Each emitted
    -- line takes the share of its OWN booked line's acreage that the draw takes
    -- of that line's OWN units -- see the long note at the write site (Codex
    -- review 2026-08-16, P2 3793063419). v_total_acres is still read above for
    -- the booking-level checks; it no longer feeds the per-line figure.

    -- WHICH TIERS ARE ALREADY USED UP.
    --
    -- An earlier draft of this migration answered that by counting how many
    -- units had been drawn in total (quote_product_draws.quantity_drawn plus
    -- live job reservations) and walking that many units down the tier list.
    -- That is unsound, and the reason is worth stating plainly because it is
    -- the defect this block exists to avoid:
    --
    --   Those totals go DOWN as well as up. void_order/cancel_order subtract
    --   from quantity_drawn (20260610185806), and job_product_draws rows are
    --   deleted outright when a job is cancelled or re-reserved. A running
    --   total that moves backwards is not a position in an ordered list. Draw
    --   tier A, draw tier B, then void the FIRST order, and the total falls
    --   back to one tier's worth -- so the next draw is priced from tier B a
    --   second time. Tier A is never sold, tier B is sold twice, and 200 units
    --   quoted at 100 x $1.00 + 100 x $2.00 bill $400 instead of $300.
    --
    -- So attribution is derived instead from the order lines that ACTUALLY
    -- still bill the customer, keyed on WHICH QUOTE LINE each was drawn from.
    -- Every line this body writes stamps order_items.quote_item_id, so a tier
    -- is consumed exactly to the extent that live lines name it.
    --
    -- WHY AN IDENTITY AND NOT THE TIER KEY (Codex review 2026-08-16, P1
    -- 3792521137 / 3792687211). The previous version keyed attribution on the
    -- pair (price_per_unit, cost_at_time_cents) carried by each order line.
    -- That key is neither unique nor immutable, and both failures cost money.
    --
    -- NOT UNIQUE: two quote lines at the same price and cost collapsed into one
    -- tier, so a booking reading 100 @ A, 100 @ B, 100 @ A billed the two A
    -- lines as a single 200-unit block sitting at the FRONT of the list. The
    -- customer's own document order was not what got drawn.
    --
    -- NOT IMMUTABLE (drift review 2026-08-16, H2 and M1). The cost half of the
    -- key moves in three distinct ways, and the earlier version of this comment
    -- named only the first:
    --
    --   1. _enforce_below_cost_line fires BEFORE INSERT OR UPDATE OF
    --      product_id, price_per_unit, total_units_needed on order_items
    --      (20260812115237:561-564) and, when the declared operation is one of
    --      create_direct_order / bulk_import_order / update_order_items /
    --      price_order, overwrites cost_at_time_cents with TODAY's catalog cost
    --      (:484-490). That rewrite is gated on the declared OPERATION, not on
    --      which column changed, so an edit to ANY of those three watched
    --      columns triggers it -- and an edit to the price rewrites BOTH halves
    --      of the tier key at once, not just the cost half.
    --   2. trg_resnapshot_order_item_cost (20260812115235:97-104) fires BEFORE
    --      UPDATE ON order_items WHEN (NEW.product_id IS DISTINCT FROM
    --      OLD.product_id) and re-snapshots cost_at_time_cents to today's
    --      catalog cost. Unlike vector 1 it is NOT gated by the four-operation
    --      list -- but it IS narrower than the trigger definition alone
    --      suggests (drift review 2026-08-16, L2): its body
    --      (20260812115235:71-92) only rewrites the snapshot when the caller
    --      left it alone (NEW.cost_at_time_cents IS NOT DISTINCT FROM OLD) and
    --      NEW.product_id IS NOT NULL, and it COALESCEs back to the old
    --      snapshot when the new product's current_cost is NULL. So it cannot
    --      clobber a cost the caller set deliberately, and it never erases one.
    --      A product swap also moves the line out of the original product's
    --      attribution set entirely, since both queries below filter on
    --      oi.product_id = v_product_id.
    --   3. A direct UPDATE order_items SET cost_at_time_cents = ... fires no
    --      trigger at all. order_items carries five triggers in the migration
    --      tree and NONE of them watches cost_at_time_cents (drift review
    --      2026-08-16, L3 -- an earlier draft of this list named only three and
    --      read as exhaustive): the below-cost trigger watches product_id /
    --      price_per_unit / total_units_needed, guard_order_item_delivery_
    --      lineage watches order_id / product_id (20260721014858:734-737), the
    --      money-rounding trigger watches total_price / profit / cost_per_unit
    --      / total_units_needed (20260809230500:263-267), the resnapshot
    --      trigger in vector 2 watches product_id, and the INSERT-time snapshot
    --      trigger is INSERT-only. Repair migrations do exactly this.
    --
    -- Under the OLD key any of these orphaned a billed line from its tier. That
    -- failure was fail-CLOSED -- the tiers stopped summing to the drawn
    -- quantity, so the conservation assert refused the whole draw with
    -- DRAW_ALLOCATION_MISMATCH rather than mis-pricing or double-selling --
    -- but it refused LEGITIMATE draws until an admin intervened.
    --
    -- Keying on quote_items.id retires all three. It is a primary key: no
    -- trigger writes it, no repair migration re-snapshots it, and it does not
    -- collapse two lines into one. The vectors above are recorded because they
    -- are still true of the COLUMNS -- an admin edit still moves a line's cost
    -- snapshot, and anything else that reasons off that pair inherits the
    -- problem -- but they no longer reach tier attribution.
    --
    -- WHAT THE STAMP SURVIVES, and what still gets past it:
    -- save_quote DELETEs quote_sections on every revision, cascading to
    -- quote_items, and reinserts them. The deferred FK installed near the end
    -- of this file moves the referential check to COMMIT, and save_quote reuses
    -- the same quote_items id on both of its paths, so an ordinary revision
    -- leaves every stamp intact. A stamp can no longer be ORPHANED at all: the
    -- FK is still NO ACTION, so a save that failed to bring an id back would
    -- abort the whole transaction rather than commit a dangling reference.
    --
    -- What still lands unattributed is narrower, and both cases are covered the
    -- same way: lines written before this migration, which carry no stamp; and
    -- lines whose quote line survives but is no longer a TIER, because its
    -- total_units_needed was edited to 0. Those fall into v_unmatched below,
    -- walk off the FRONT of the list, and are REFUSED outright by
    -- DRAW_MIXED_TIER_UNMATCHED_LINE the moment the product carries more than
    -- one distinct (price, cost). So the front-walk only ever runs where every
    -- tier row shares one price and one cost, and at a single price which
    -- identically-priced line a unit came off cannot change the bill.
    --
    -- Cancelled/voided are the two reversal states in orders_status_check
    -- ('confirmed','partially_fulfilled','fulfilled','cancelled','voided'),
    -- and they reverse DIFFERENT amounts, so they are treated differently:
    --
    --   void_order   subtracts the FULL quantity from quantity_drawn
    --                (20260610185806:493-505). A voided order therefore holds
    --                no booking balance at all, so its lines drop out entirely
    --                and the whole tier returns to the pool.
    --   cancel_order subtracts only the UNDELIVERED portion
    --                (20260610185806:807-820). Delivered units stay drawn and
    --                stay billed, so they must keep holding their tier -- only
    --                the undelivered remainder returns to the pool.
    --
    -- In practice a cancel of a partially delivered order does not land in
    -- 'cancelled' at all: cancel_order routes 'partially_fulfilled' orders to
    -- _close_undelivered_order_remainder_20260718 (20260721014858:1358), which
    -- shrinks total_units_needed to quantity_delivered (:1139) and ends at
    -- 'fulfilled' (:1151) -- so those orders stay in this set at exactly their
    -- surviving quantity via the ELSE branch. The 'cancelled' CASE below is
    -- therefore a no-op on current data (verified read-only against live
    -- 2026-08-16: zero cancelled, confirmed, or voided orders carry delivered
    -- units, and zero quote/product pairs bill more units than are drawn). It
    -- is written anyway because no CHECK constraint enforces that invariant,
    -- and if it ever slipped, excluding cancelled lines outright would free a
    -- tier that is still being billed and re-sell it.
    --
    -- Soft-deleted ORDERS (orders.deleted_at -- order_items has no such column)
    -- are deliberately NOT excluded: a soft delete does not reverse
    -- quantity_drawn, so dropping those lines here would desync attribution from
    -- the balance guard above.
    --
    -- Job reservations DO consume a tier, and are taken off the front with the
    -- legacy lines below. They hold booking balance (already subtracted from
    -- v_remaining above) but they write no order_items row, so nothing in the
    -- `billed` set can see them. Leaving them out would hand the tier they are
    -- holding back to the next order -- the same unit sold twice, once on the
    -- job and once on the order.
    --
    -- Which tier a job should consume is a business choice, not a technical
    -- one. Job chemicals are billed at their own price
    -- (job_chemicals.price_per_unit_cents, 20260713060000:312,547), so the job
    -- document's total does not change either way; what changes is which tiers
    -- are left for the customer's later orders. Front-of-list is chosen here
    -- because it is the same convention the legacy averaged code implicitly
    -- used, it conserves quantity, and it is the only option that cannot
    -- re-sell a tier. If Mason wants job draws to consume the LAST tier
    -- instead (leaving the cheaper tiers for orders), that is a one-line change
    -- to the ORDER BY this skip walks -- it is not a correctness fix.
    --
    -- No live data depends on this today: verified read-only 2026-08-16 that
    -- job_product_draws is empty and no quote has more than one price tier for
    -- the same product.
    --
    -- Legacy lines drawn under the old weighted-average code carry an averaged
    -- price that matches no tier key. They are counted here and taken off the
    -- FRONT of the tier list, which is the position the averaged code
    -- implicitly assumed. It conserves quantity and degrades to a no-op once
    -- there are none. (Verified read-only against live 2026-08-15: no quote
    -- has more than one price tier for the same product, so no such line
    -- exists today -- this is a defensive path, not a live migration concern.)
    SELECT COALESCE(SUM(
             CASE WHEN o.status = 'cancelled'
                  THEN COALESCE(oi.quantity_delivered, 0)
                  ELSE COALESCE(oi.total_units_needed, 0)
             END), 0)
    INTO v_unmatched
    FROM order_items oi
    JOIN orders o ON o.id = oi.order_id
    WHERE o.quote_id = p_quote_id
      AND o.booking_draw IS TRUE
      AND o.status <> 'voided'
      AND oi.product_id = v_product_id
      -- "This billed line names no tier row that still exists." The mirror
      -- half of the LEFT JOIN further down, which is now keyed on the same
      -- identity (Codex review 2026-08-16, P1 3792521137 / 3792687211).
      --
      -- Two populations fall in here, and both want the same treatment:
      --
      --   1. quote_item_id IS NULL -- written by the pre-cutover body, which
      --      stamped nothing. `qi.id = NULL` is never true, so these are caught
      --      with no special case.
      --   2. quote_item_id names a line that survives but is no longer a tier
      --      (its total_units_needed was edited to 0 or below).
      --
      -- A third population -- "quote_item_id names a quote line that no longer
      -- exists" -- was listed here while the FK was ON DELETE SET NULL, and is
      -- now unreachable. The FK is NO ACTION DEFERRABLE INITIALLY DEFERRED, so
      -- a revision that failed to bring an id back aborts at COMMIT instead of
      -- committing an orphan. Nothing can leave a stamp pointing at a deleted
      -- quote line. This test still tolerates it (the NOT EXISTS simply
      -- matches), so the code stays correct if that ever changes -- but no live
      -- route produces it.
      --
      -- All three are counted into v_unmatched, walked off the FRONT of the
      -- document-ordered tier list by v_skip, and -- crucially -- refused
      -- outright by DRAW_MIXED_TIER_UNMATCHED_LINE below whenever the product
      -- carries more than one distinct (price, cost). That refusal is what
      -- makes the front-walk sound rather than a guess: it only ever runs on a
      -- product whose every tier row carries ONE price and ONE cost, and at a
      -- single price it cannot matter which identically-priced line a unit came
      -- off. Where the stamp is missing the fallback is therefore "match on
      -- today's price and cost", and where even that is ambiguous the draw
      -- stops instead of guessing.
      --
      -- The old form of this test compared (price_per_unit, cost_at_time_cents)
      -- with IS NOT DISTINCT FROM on both halves, mirroring the old join. That
      -- discipline is retired with the key it protected: quote_items.id is a
      -- NOT NULL primary key, so `=` is total here and the NULL-vs-NULL hazard
      -- is gone. What must still be mirrored is the PARTITION -- a billed line
      -- has to be counted by exactly one of this test and that join, or the
      -- same units are billed twice or freed while still billed. If either side
      -- is edited, edit both.
      --
      -- One asymmetry with the tiers CTE is deliberate and worth naming (drift
      -- review 2026-08-16, L6): tiers additionally INNER JOINs quote_sections
      -- for its ordering columns, and this NOT EXISTS does not. That cannot
      -- drop a row, because quote_items.section_id is NOT NULL and REFERENCES
      -- quote_sections(id) ON DELETE CASCADE (20260206172436:176), so the join
      -- is total. The partition is exact -- but it leans on that foreign key,
      -- so if it is ever dropped this test must join quote_sections too.
      AND NOT EXISTS (
        SELECT 1
        FROM quote_items qi
        WHERE qi.id = oi.quote_item_id
          AND qi.quote_id = p_quote_id
          AND qi.product_id = v_product_id
          AND COALESCE(qi.total_units_needed, 0) > 0
      );

    -- Fail closed on a mixed-tier booking whose billed lines no longer name a
    -- tier that exists. Consuming those units off the FRONT of the list, as the
    -- block above does, is only sound when they really did come off the front.
    -- That holds for the legacy averaged body, which priced a whole product at
    -- one figure, and it holds for any product whose tier rows all share one
    -- price and one cost. It does NOT hold on a genuinely mixed booking.
    --
    -- The stamp makes this rarer than it was but does not remove it, and the
    -- guard is deliberately kept exactly as fail-closed as before (this is the
    -- "keep every existing refusal" half of the 2026-08-16 provenance rework).
    -- Two live routes still land here:
    --
    --   1. Lines drawn before this migration, which carry no stamp at all.
    --   2. A quote line that survives a revision but is edited down to zero
    --      units, so it stops being a tier while lines billed against it are
    --      still standing.
    --
    -- A revision ORPHANING a stamp is no longer one of them: the deferred FK
    -- keeps the id alive across save_quote's delete-and-reinsert, and refuses
    -- to commit if it ever did not.
    --
    -- Worked example (Codex review 2026-08-16, CRX-MONEY-TIER-001, restated for
    -- the stamp): book 100 units at $1.00 and 100 at $2.00; draw the $1.00 tier
    -- in full and 50 of the $2.00 tier; void the $1.00 order, which returns
    -- that tier to the pool; revise the quote so the surviving line's stamp
    -- names a quote line that no longer exists; draw the remaining 150. Without
    -- this refusal the orphaned 50 units come off the front and the booking
    -- bills $350.00 against a $300.00 order. DRAW_ALLOCATION_MISMATCH below
    -- cannot see it: that assertion fires only when the pool is too SMALL to
    -- absorb the draw, never when it is too large.
    --
    -- This same refusal is the net under the cutover race described at the top
    -- of this file. A legacy averaged draw that commits just after the preflight
    -- scan leaves precisely this trace -- billed units naming no live tier --
    -- so the next draw on that booking stops loudly instead of quietly
    -- misbilling the remainder.
    --
    -- Still counted on (price, cost), NOT on the number of tier ROWS, and that
    -- is the point rather than a leftover: two quote lines at the SAME price
    -- and cost are now two separate tier rows, but which of them an unstamped
    -- unit came off cannot change what the customer is billed. Counting rows
    -- here would refuse a perfectly determinate draw -- e.g. the same product
    -- booked into two fields at one price, drawn once before this migration.
    -- Distinct (price, cost) is exactly the condition under which the
    -- front-walk stops being money-exact.
    SELECT count(DISTINCT (qi.price_per_unit, qi.cost_at_quote_cents))
    INTO v_tier_count
    FROM quote_items qi
    WHERE qi.quote_id = p_quote_id
      AND qi.product_id = v_product_id
      AND COALESCE(qi.total_units_needed, 0) > 0;

    IF COALESCE(v_tier_count, 0) > 1 AND COALESCE(v_unmatched, 0) > 0 THEN
      RAISE EXCEPTION
        'DRAW_MIXED_TIER_UNMATCHED_LINE: % unit(s) already billed against this booking for % do not name any of its % booked price tiers, so which tiers those units consumed is not known. Drawing more could bill the same units twice. Void and re-book the order(s) holding those units, or undo the quote revision that changed those lines, then re-try.',
        v_unmatched, COALESCE(v_product_name, v_product_id::text), v_tier_count;
    END IF;

    -- Job reservations consume from the front alongside the legacy lines.
    v_skip := COALESCE(v_unmatched, 0) + COALESCE(v_job_drawn, 0);
    v_over := 0;

    v_alloc_left := v_qty;

    FOR v_tier IN
      WITH tiers AS (
        SELECT
          -- IMMUTABLE TIER PROVENANCE (Codex review 2026-08-16, P1 x2 --
          -- 3792521137 and 3792687211). A "tier" is now ONE QUOTE LINE, not a
          -- (price, cost) bucket aggregated across lines.
          --
          -- The old GROUP BY (price, cost) merged every quote line sharing a
          -- key into a single tier, and that merge caused two distinct money
          -- defects that no amount of downstream patching could reach:
          --
          --   1. INTERLEAVING. A booking reading 100 @ A, 100 @ B, 100 @ A
          --      collapsed to A=200, B=100, and the merged A sorted to A's
          --      FIRST document position. A 150-unit draw then billed all 150
          --      at A, where consuming the document top-down owes 100 A and
          --      50 B. The customer was billed the wrong tier's price.
          --   2. ROUNDING BOUNDARY. Merging two lines moved the cumulative
          --      rounding basis off the boundary save_quote booked them at.
          --      Two 0.5-unit lines at $1.01 book 0.51 + 0.51 = $1.02; merged
          --      into one 1.0-unit tier they extend to $1.01, underbilling a
          --      cent per merged pair.
          --
          -- Keying on qi.id fixes both at the source: lines never merge, each
          -- keeps its own document position, and each rounds against its own
          -- booked extension. It also gives every line written below a real
          -- quote_item_id to stamp, which is what lets the next draw match
          -- billed lines back EXACTLY instead of guessing by (price, cost).
          qi.id                  AS quote_item_id,
          qi.price_per_unit      AS price,
          qi.cost_at_quote_cents AS cost_cents,
          COALESCE(qi.total_units_needed, 0) AS units,
          -- Per-LINE now, not per-(price,cost)-bucket. The write site below
          -- still takes COALESCE(v_tier.unit_size, v_unit_size), so a line
          -- with no pack size falls back to the product-level value exactly as
          -- before (RLS review 2026-08-16, M1).
          qi.unit_size           AS unit_size,
          -- Per-LINE booked acreage, replacing the by-quantity proration the
          -- write site used to do (Codex review 2026-08-16, P2 3793063419).
          -- Splitting one draw's acres in proportion to units is wrong the
          -- moment two lines carry different rates: 100u/100ac + 100u/10ac
          -- drew two 55-acre lines, a figure neither line was booked at, and
          -- complete_delivery copies acres into invoice_items. With the line's
          -- own identity in hand its own booked acreage is simply available.
          qi.acres               AS line_acres,
          COALESCE(qi.total_units_needed, 0) AS line_units,
          -- Document order is (section position, then line position within the
          -- section). quote_items.sort_order restarts per section, so ordering
          -- on it alone ties two lines that sit in different sections and falls
          -- through to price -- which is not the order the customer sees.
          -- Both columns are NOT NULL live, so no COALESCE is needed.
          --
          -- No longer an aggregate at all. The earlier version had to take
          -- element 1 of an array_agg to keep (section, line) an atomic pair
          -- while collapsing many lines into one tier; one row per line makes
          -- the genuine document position directly available, so the class of
          -- bug that fix defended against cannot arise here.
          qs.sort_order          AS section_ord,
          qi.sort_order          AS ord
        FROM quote_items qi
        JOIN quote_sections qs ON qs.id = qi.section_id
        WHERE qi.quote_id = p_quote_id
          AND qi.product_id = v_product_id
          -- > 0, whereas v_booked above sums over ALL of the product's quote
          -- lines with no such filter (drift review 2026-08-16, L5). A
          -- zero-unit line is harmless either way. A NEGATIVE one -- which no
          -- CHECK currently forbids on quote_items.total_units_needed -- makes
          -- the two disagree, and it is worth being precise about WHICH guard
          -- covers that, because the first version of this comment named the
          -- wrong one (RLS review 2026-08-16, M2).
          --
          -- The negative line SUBTRACTS from v_booked and is excluded from the
          -- tiers, so the tier pool comes out LARGER than the balance, never
          -- smaller: sum(tiers) >= v_booked >= v_remaining >= v_qty. The
          -- allocation assertion below fires only when the pool is too SMALL to
          -- absorb the draw, so it cannot fire on this case at all. What
          -- actually holds the line is the v_remaining balance guard further
          -- up, which caps the draw at booked-minus-drawn using the reduced
          -- v_booked -- so the customer is never billed for more units than the
          -- (negative-inclusive) booking supports, and every unit billed still
          -- comes from a real positive tier at that tier's own price.
          AND COALESCE(qi.total_units_needed, 0) > 0
      ),
      -- Units still billed to the customer. Voided orders drop out entirely;
      -- cancelled orders keep only their delivered units. Same rule as v_skip
      -- above -- see the long comment there for why the two reversal states
      -- differ.
      --
      -- KEYED BY PROVENANCE (Codex review 2026-08-16, P1 3792521137 /
      -- 3792687211). Every line this body writes carries the id of the quote
      -- line it was drawn from, so it can be matched back EXACTLY. Lines
      -- written by the OLD body carry NULL there and are handled separately
      -- below, by the same front-walk v_skip has always used.
      --
      -- SPLIT AGAIN BY PRICE (Mason's rule, 2026-08-19). Changing the price on
      -- a partly-drawn booking must not rewrite what the customer was already
      -- billed: already-drawn units KEEP the price they were billed at, and
      -- only the units still owing use the new price. A genuine early-price
      -- error is corrected with a credit memo, not by silently rebilling
      -- delivered product.
      --
      -- So each tier's history divides in two, on whether the order line was
      -- billed at the price the quote line carries TODAY:
      --
      --   * units_current / money -- billed at the current price. These are
      --     still "live" against this price, so they remain the telescoping
      --     rounding basis: the next draw bills the running total of the whole
      --     price band minus the cents already standing in it, which is what
      --     stops four 0.25-unit draws on a $1.01 tier from billing $1.00.
      --   * units_settled -- billed at some other price. These are FINISHED.
      --     They still consume the tier's capacity (the customer has had that
      --     product and been billed for it, so it is no longer available to
      --     draw), but they are never re-based and their money never enters
      --     the basis. Re-basing them is exactly the rebilling Mason ruled out.
      --
      -- The comparison is against ti.price -- the quote line's price_per_unit
      -- as it stands now -- not against a remembered figure, so it re-partitions
      -- correctly if the price is changed again, or changed back.
      --
      -- IS NOT DISTINCT FROM, not =, so a NULL price on a billed line lands in
      -- units_settled rather than vanishing from both halves. ti.price itself
      -- cannot be NULL here: BOOKED_PRICE_REQUIRED above refuses the draw on a
      -- booked line with units > 0 and no price, and tiers only carries lines
      -- with units > 0. Numeric equality is exact-decimal in PostgreSQL and
      -- ignores trailing-zero scale, so 1.00 and 1.0000 match as they should.
      --
      -- The JOIN to tiers is what makes ti.price reachable. It cannot change
      -- which rows are counted: the outer LEFT JOIN below already keeps only
      -- billed rows whose quote_item_id names a live tier, and every billed row
      -- that does NOT is counted by the v_unmatched front-walk instead. The
      -- partition against v_unmatched is therefore unchanged -- still exactly
      -- one side per billed line.
      billed_stamped AS (
        SELECT
          oi.quote_item_id       AS quote_item_id,
          -- Units billed at the tier's CURRENT price -- the live rounding basis.
          SUM(
            CASE WHEN oi.price_per_unit IS NOT DISTINCT FROM ti.price
                 THEN CASE WHEN o.status = 'cancelled'
                           THEN COALESCE(oi.quantity_delivered, 0)
                           ELSE COALESCE(oi.total_units_needed, 0)
                      END
                 ELSE 0
            END) AS units_current,
          -- Units billed at some OTHER price -- settled. Capacity only.
          SUM(
            CASE WHEN oi.price_per_unit IS DISTINCT FROM ti.price
                 THEN CASE WHEN o.status = 'cancelled'
                           THEN COALESCE(oi.quantity_delivered, 0)
                           ELSE COALESCE(oi.total_units_needed, 0)
                      END
                 ELSE 0
            END) AS units_settled,
          -- MONEY actually standing against this tier key AT THE CURRENT PRICE,
          -- in dollars, on the same surviving quantity units_current counts
          -- (Codex push-proof 2026-08-16, CRX-MONEY-LIFECYCLE-001, High).
          --
          -- The money and the units MUST describe the same surviving rows, so
          -- the cancelled branch is mirrored here: a cancelled order keeps only
          -- its delivered units, so it may keep only the value of those units,
          -- not the whole line's total_price. Valuing them at the line's own
          -- price_per_unit is exact -- that is the price they were billed at.
          --
          -- Settled money is deliberately absent. It is not zero and it is not
          -- forgotten: it stands on the invoice exactly as billed. It simply
          -- takes no part in the arithmetic for the units still owing, because
          -- those units are priced from a fresh basis at the new price.
          --
          -- Why this column has to exist at all: the previous version re-based
          -- the running total on surviving UNITS and assumed the surviving
          -- lines held ROUND(price * units, 2) cents. A void breaks that
          -- assumption. Two 0.25-unit draws at $0.50 write $0.13 and $0.12;
          -- void the FIRST and 0.25 surviving units carry $0.12, not $0.13, so
          -- a units-only basis re-billed $0.12 and left the customer charged
          -- $0.24 for half a unit that costs $0.25. Which of two identical
          -- draws was voided must not change the bill.
          SUM(
            CASE WHEN oi.price_per_unit IS NOT DISTINCT FROM ti.price
                 THEN CASE WHEN o.status = 'cancelled'
                           THEN ROUND(COALESCE(oi.price_per_unit, 0)
                                      * COALESCE(oi.quantity_delivered, 0), 2)
                           ELSE COALESCE(oi.total_price, 0)
                      END
                 ELSE 0
            END) AS money
        FROM order_items oi
        JOIN orders o ON o.id = oi.order_id
        JOIN tiers ti ON ti.quote_item_id = oi.quote_item_id
        WHERE o.quote_id = p_quote_id
          AND o.booking_draw IS TRUE
          AND o.status <> 'voided'
          AND oi.product_id = v_product_id
          AND oi.quote_item_id IS NOT NULL
        GROUP BY oi.quote_item_id
      )
      SELECT
        t.quote_item_id,
        t.price,
        t.cost_cents,
        t.unit_size,
        t.line_acres,
        t.line_units,
        -- What this tier still has available to draw. BOTH halves of the
        -- billed history are subtracted: units already billed at the current
        -- price, and units settled at an earlier price. A settled unit has been
        -- delivered and charged, so it is gone from the booking whatever price
        -- it went out at -- treating it as still available would sell the same
        -- product twice.
        --
        -- GREATEST(..., 0) clamps PER TIER (drift review 2026-08-16, L7) so a
        -- negative tier cannot silently eat a neighbour's units.
        --
        -- The clamp alone is NOT sufficient, and an earlier version of this
        -- comment wrongly said it was ("bounded on both sides regardless by the
        -- v_remaining balance guard and DRAW_ALLOCATION_MISMATCH"). Neither
        -- bound sees an over-billed tier. v_remaining works on PER-PRODUCT
        -- aggregates, and DRAW_ALLOCATION_MISMATCH fires only when the pool is
        -- too SMALL. So the excess this clamp discards was invisible. It is
        -- carried out as the "over" column below and refused after the loop
        -- (DRAW_TIER_OVERCONSUMED). See that guard for the worked example.
        GREATEST(
          t.units
            - COALESCE(b.units_current, 0)
            - COALESCE(b.units_settled, 0), 0) AS units,
        -- Units billed against this tier BEYOND what the tier now holds --
        -- exactly the quantity the clamp above throws away. Counted across both
        -- halves, for the same reason: an over-draw is an over-draw whether the
        -- excess was billed at today's price or an earlier one.
        GREATEST(
          COALESCE(b.units_current, 0)
            + COALESCE(b.units_settled, 0)
            - t.units, 0) AS over,
        -- Units already billed at this tier's CURRENT price by earlier draws.
        -- This is the rounding BASIS for the money below, not a quantity the
        -- loop spends. See the telescoping comment at v_line_total.
        --
        -- Settled units are excluded on purpose. That is the whole of Mason's
        -- rule in one expression: a unit billed at a price the quote no longer
        -- carries is finished, so it must not appear in a running total that
        -- the next draw subtracts money from. If it did, the new units would be
        -- billed the difference between the old and new price on quantity the
        -- customer has already paid for -- a silent rebill.
        --
        -- Clamped to the current-price budget the line still has, which is its
        -- booked units less what is settled. (The over-billed excess is refused
        -- separately by DRAW_TIER_OVERCONSUMED, and that guard aborts the whole
        -- transaction, so the clamp cannot ship a wrong number -- it only keeps
        -- this column from going out of range on a run that is about to roll
        -- back anyway.)
        LEAST(
          COALESCE(b.units_current, 0),
          GREATEST(t.units - COALESCE(b.units_settled, 0), 0)) AS prior,
        -- Cents already standing against this tier key AT THE CURRENT PRICE.
        -- Deliberately NOT clamped the way "prior" is: this is a statement of
        -- fact about money that has been billed, and shrinking it would
        -- re-invent the very assumption CRX-MONEY-LIFECYCLE-001 was about --
        -- that the surviving lines hold whatever the arithmetic says they
        -- should. The one case where it can exceed the tier's own extension is
        -- an over-billed tier, which DRAW_TIER_OVERCONSUMED refuses outright
        -- after the loop; the GREATEST at v_line_total keeps the interim value
        -- in range until that guard aborts the transaction.
        COALESCE(b.money, 0) AS money
      FROM tiers t
      LEFT JOIN billed_stamped b
        -- EXACT provenance, replacing the (price, cost) key this join used to
        -- carry (Codex review 2026-08-16, P1 3792521137 / 3792687211).
        --
        -- quote_items.id is a NOT NULL primary key and order_items.quote_item_id
        -- REFERENCES it, so plain `=` is total here and there is no NULL-vs-NULL
        -- question to get wrong -- billed_stamped already filters
        -- quote_item_id IS NOT NULL, and the tiers side is a primary key. The
        -- long-standing IS NOT DISTINCT FROM discipline that used to live in
        -- this comment existed only because the old key included a NULLABLE
        -- cost column; keying on an identity retires that hazard rather than
        -- managing it.
        --
        -- What DOES still have to be mirrored token for token is the partition
        -- rule: a billed line must be counted by EXACTLY ONE of this join and
        -- the v_unmatched front-walk above, or the same units are counted twice
        -- (double-charging) or zero times (re-selling a tier that is still
        -- billed). The mirror above is now the same test in the negative --
        -- "no tier row carries this line's quote_item_id" -- so the two split
        -- the set exactly. If either side is edited, edit both.
        ON b.quote_item_id = t.quote_item_id
      -- Document order, with the line's own id as a deterministic tiebreak.
      -- (section_ord, ord) is not unique-by-constraint, and an unstable order
      -- here would make WHICH tier a partial draw lands in vary between calls.
      ORDER BY t.section_ord, t.ord, t.quote_item_id
    LOOP
      -- Over-consumption is accumulated across EVERY tier, so this loop no
      -- longer EXITs at the allocation boundary -- it CONTINUEs, leaving the
      -- tiers past that point still inspected. Tier counts per product are in
      -- the single digits, so walking the tail costs nothing.
      v_over := v_over + COALESCE(v_tier.over, 0);
      IF v_alloc_left <= 0 THEN CONTINUE; END IF;

      v_tier_units := v_tier.units;

      -- Only legacy averaged units walk the list; everything else was already
      -- subtracted per tier by the LEFT JOIN above.
      IF v_skip > 0 THEN
        IF v_skip >= v_tier_units THEN
          v_skip := v_skip - v_tier_units;
          CONTINUE;
        END IF;
        v_tier_units := v_tier_units - v_skip;
        v_skip := 0;
      END IF;

      v_take := LEAST(v_tier_units, v_alloc_left);
      IF v_take <= 0 THEN CONTINUE; END IF;
      v_alloc_left := v_alloc_left - v_take;

      -- Exact whole-cent unit cost straight from the quote-time snapshot; no
      -- average, so nothing to round at the unit level. The division of integer
      -- cents by 100 is already exact -- ROUND here only pins the numeric SCALE
      -- to two places so the stored value looks like every other order path's,
      -- rather than carrying a long trailing-zero tail. It changes no value.
      -- Verified live 2026-08-15: _enforce_below_cost_line overwrites
      -- cost_per_unit/cost_at_time_cents only when the declared operation is one
      -- of create_direct_order, bulk_import_order, update_order_items or
      -- price_order. This path declares draw_down_quote, so the per-tier
      -- snapshot cost written here survives the trigger.
      v_tier_cost_unit := ROUND(v_tier.cost_cents::numeric / 100, 2);

      -- Money is rounded only AFTER extension by quantity, never before -- and,
      -- since the 2026-08-16 push-proof (CRX-MONEY-TIER-ROUND-001, High), the
      -- extension is CUMULATIVE per tier rather than per draw.
      --
      -- The earlier form was ROUND(price * take, 2) on each draw in isolation.
      -- That is exact for whole-unit draws, but draw quantities are genuinely
      -- fractional -- the draw box in QuoteBuilder is step="any", and so are the
      -- quote-line quantity boxes it draws against -- and on a fractional draw
      -- the per-draw rounding residual does not cancel. It ACCUMULATES across
      -- partial draws, so the tier ends up billed for more (or less) than its
      -- own authoritative extension. Worked case from the proof: 0.50 units at
      -- $0.50 plus 0.50 units at $1.50 books $1.00; drawn as four 0.25-unit
      -- draws the old form billed 2 x $0.13 + 2 x $0.38 = $1.02. Two cents
      -- invented out of rounding, and it grows with the number of partial draws.
      --
      -- The fix is to round the RUNNING TOTAL and subtract what is already
      -- charged. After this draw the tier has been billed for (prior + take)
      -- units, whose authoritative value is ROUND(price * (prior + take), 2).
      -- Subtract the money already standing against the tier and the remainder
      -- is what this line owes. Successive draws therefore telescope: whatever
      -- sequence of partial draws consumes a tier, the surviving lines sum to
      -- EXACTLY ROUND(price * units_billed_at_that_tier, 2), with no
      -- path-dependence and no accumulating residual. On a whole-unit draw this
      -- is identical to the old expression, so nothing changes for the ordinary
      -- case.
      --
      -- The subtrahend is v_tier.money -- the cents ACTUALLY standing on the
      -- surviving lines -- and NOT the computed ROUND(price * prior, 2). Those
      -- two agree in the ordinary case but diverge after a void, and using the
      -- computed figure made the final bill depend on WHICH of two identical
      -- draws had been reversed (Codex push-proof 2026-08-16,
      -- CRX-MONEY-LIFECYCLE-001, High). Reading the real money instead makes
      -- every path self-correcting, and it also repairs, on the next draw
      -- against that tier, a tier that legacy per-draw rounding had already
      -- over- or under-billed.
      --
      -- prior and money are keyed on the tier each line was WRITTEN at, not on
      -- units-drawn-from-the-product. Legacy averaged lines carry a DIFFERENT
      -- price and so land under a different key; they are handled by v_skip and
      -- correctly contribute 0 here, because this tier has genuinely not been
      -- billed for them.
      --
      -- GREATEST(..., 0): on an already over-billed tier the remainder can come
      -- out negative -- a credit. This path does not issue one. Refunding a
      -- historical over-charge belongs in a credit memo against the order that
      -- carries it, not silently inside an unrelated draw line, and a negative
      -- total_price would be refused by the whole-cent money CHECKs anyway. The
      -- clamp writes 0 and the over-charge stands, visible, on the line that
      -- created it. It hides nothing that is not already surfaced: the quantity
      -- form of the same condition is carried out as "over" and refused after
      -- the loop by DRAW_TIER_OVERCONSUMED.
      v_line_total := GREATEST(
                        ROUND(v_tier.price * (v_tier.prior + v_take), 2)
                        - v_tier.money, 0);

      -- COST is deliberately NOT telescoped. This asymmetry is load-bearing
      -- (Codex push-proof 2026-08-16, CRX-MONEY-PROFIT-001, High).
      --
      -- order_items.profit is not the caller's to choose. The canonical trigger
      -- from 20260809230500 overwrites any supplied profit with total_price -
      -- ROUND(cost_per_unit * total_units_needed, 2) -- a PER-LINE, explicitly
      -- non-cumulative cost. A cumulative v_line_cost therefore never reaches
      -- the stored line profit at all; it only desynchronises the order header
      -- and the commission basis from the lines they are meant to summarise.
      -- Measured shape: a $1.50 sale at $0.50 cost drawn as two 0.25-unit draws
      -- stores line profits of $0.25 + $0.24 = $0.49 under a header claiming
      -- $0.50.
      --
      -- So the cost basis is computed with the SAME expression the trigger
      -- uses, and the header below accumulates exactly the per-line figures the
      -- trigger will go on to store. Header, lines, and commission basis then
      -- agree by construction -- the invariant the 2026-08-09 decision exists
      -- to hold. The cost side keeps the per-draw rounding residual that the
      -- revenue side now sheds: a sub-cent artefact on internal margin, and the
      -- same one every other order path already carries. Shedding it there too
      -- means changing the shared canonical trigger for ALL order lines, which
      -- is a wider, separate change and is deliberately not made here.
      v_line_cost  := ROUND(v_tier_cost_unit * v_take, 2);

      -- ACRES COME FROM THE LINE'S OWN BOOKED RATE (Codex review 2026-08-16,
      -- P2 3793063419), not from prorating one whole-draw figure by units.
      --
      -- The previous form computed a single v_draw_acres for the product --
      -- ROUND(total_acres * qty / booked, 2) -- and handed it out in proportion
      -- to each tier's units. That is only right when every booked line for the
      -- product carries the same acres-per-unit. The moment two lines differ it
      -- invents a rate neither line was booked at: 100 units over 100 acres
      -- plus 100 units over 10 acres, drawn in full, wrote 55 acres on each of
      -- the two lines. Nothing on the booking says 55, and the figure does not
      -- stay internal -- complete_delivery copies order_items.acres straight
      -- into invoice_items, so it reaches the customer's paperwork.
      --
      -- With the quote line's own identity in hand its own booked acreage and
      -- its own booked quantity are directly available, so the line simply gets
      -- the share of ITS OWN acres that this draw takes of ITS OWN units. The
      -- two lines above now correctly read 100 and 10.
      --
      -- line_units is guaranteed > 0 by the tiers CTE filter, so the division
      -- is safe; the guard is written anyway because the filter and this
      -- division live 300 lines apart. A line booked with no acreage stays
      -- NULL rather than becoming a zero -- 0 acres and "not recorded" are
      -- different statements on a customer's order line.
      --
      -- No residual-absorbing last line any more, because there is no longer a
      -- whole-draw total the parts have to add back up to: each line's acreage
      -- is now an independent statement about its own booked line, and the only
      -- rounding is the single ROUND on that line's own figure. On a one-tier
      -- draw this is arithmetically identical to what the single-line version
      -- wrote (v_booked and v_total_acres collapse to that line's own values,
      -- and v_take = v_qty), so nothing changes for the ordinary case.
      v_tier_acres := CASE
        WHEN v_tier.line_acres IS NULL OR COALESCE(v_tier.line_units, 0) <= 0
          THEN NULL
        ELSE ROUND(v_tier.line_acres * v_take / v_tier.line_units, 2)
      END;

      -- Disclosed behaviour change (drift review 2026-08-16, NIT2): this is a
      -- single counter across the WHOLE draw, so the sort_order written below
      -- runs 1..M over every line of every product, where the single-line
      -- version wrote 1..N with one line per product. On a one-tier draw the
      -- numbering is unchanged; on a multi-tier draw the customer's order shows
      -- more lines and therefore higher line numbers. Deliberate -- lines are
      -- emitted product by product and tier by tier in document order, so a
      -- single ascending counter preserves that order exactly, whereas a
      -- per-product counter would repeat numbers across products.
      v_line_count := v_line_count + 1;

      INSERT INTO order_items (order_id, product_id, product_name,
        price_per_unit, cost_per_unit, acres,
        total_units_needed, unit_size, total_price, profit, net_margin,
        quantity_delivered, quantity_remaining, sort_order, notes,
        cost_at_time_cents, -- SNAPSHOT
        quote_item_id       -- PROVENANCE
        )
      VALUES (v_order_id, v_product_id, COALESCE(v_product_name, ''),
        v_tier.price, v_tier_cost_unit, v_tier_acres,
        v_take, COALESCE(v_tier.unit_size, v_unit_size), v_line_total,
        v_line_total - v_line_cost,
        CASE WHEN v_tier.price > 0
          THEN ROUND(((v_tier.price - v_tier_cost_unit) / v_tier.price) * 100, 2)
          ELSE 0 END,
        0, v_take, v_line_count,
        'Drawn from booking ' || v_quote.quote_number,
        -- SNAPSHOT: a partial draw is a conversion too. This tier's own
        -- quote-time cost, already integer cents, is stamped here so the line
        -- profit, the order header, the commission basis and the reports all
        -- share ONE value. Without the stamp the row inserts with a NULL
        -- cost_at_time_cents and trg_snapshot_order_item_cost writes TODAY's
        -- catalog cost, splitting the reports from the order totals. Unknown
        -- historical cost is rejected above; it must never be converted into a
        -- real zero-cost order line.
        v_tier.cost_cents,
        -- PROVENANCE: which booked quote line this order line was drawn from
        -- (Codex review 2026-08-16, P1 3792521137 / 3792687211). This is the
        -- root fix the rest of this body is built on -- the tier attribution
        -- above reads exactly this column back on the NEXT draw, so a line that
        -- fails to stamp here would be re-attributed by the front-walk and
        -- could re-sell its tier.
        --
        -- The column already existed on order_items and is already written by
        -- the FULL-conversion path (convert_quote_to_order); only this partial
        -- path left it NULL. Nothing downstream has to change to accept it:
        -- src/types/index.ts already declares quote_item_id as string | null,
        -- and every existing consumer already handles the NULL that legacy rows
        -- carry. Filling it strictly ADDS information.
        --
        -- The postflight assertion at the end of this migration re-reads the
        -- installed source and refuses the whole apply if this stamp is not
        -- present, so the body cannot ship with the attribution reading a
        -- column the writes never populate.
        v_tier.quote_item_id);

      v_total_price := v_total_price + v_line_total;
      v_total_cost := v_total_cost + v_line_cost;
    END LOOP;

    -- Fail closed when a tier is billed for more units than it now holds. That
    -- means the units already drawn can no longer be attributed to the tiers as
    -- they stand, so any further split is a guess.
    --
    -- This is reachable through a SUPPORTED workflow, not just a hand-edit
    -- (Codex review 2026-08-16, second HIGH). Revising a booking is allowed by
    -- save_quote's drawn-product guard on the PER-PRODUCT aggregate alone --
    -- 20260812115236:844 groups by product_id and compares total booked against
    -- total drawn, with no tier attribution preserved. So: book 200 units at
    -- one price, draw 150 of them, then revise the booking to 100 units at a
    -- lower price plus 100 at the original one. Booked (200) still covers drawn
    -- (150), so the revision saves. The 150 billed units still match the
    -- original tier, which now holds only 100 -- the clamp above silently
    -- discarded that 50-unit overhang, the remaining 50 units were drawn from
    -- the cheaper tier, and the booking billed more than its revised total.
    -- v_remaining could not catch it (per-product aggregate) and
    -- DRAW_ALLOCATION_MISMATCH could not catch it (the pool was large enough).
    --
    -- This guard is also the net under the coincidental-average case of the
    -- cutover race described at the top of this file: a late legacy averaged
    -- draw whose average happens to equal a real tier key escapes the unmatched
    -- -line guard, but it is attributed wholly to that one tier while it
    -- actually consumed several, so it over-bills that tier and stops here.
    --
    -- This migration now carries the provenance an earlier draft of this
    -- comment described as out of scope: every line written below stamps
    -- order_items.quote_item_id, so both scenarios are normally caught EARLIER
    -- and more precisely than here. In the revision case the stamps SURVIVE:
    -- the deferred FK installed further down lets save_quote delete and
    -- reinsert the same quote_items ids inside one transaction, so the next
    -- draw resolves attribution by identity and never reaches this net at
    -- all; in the cutover-race case a late legacy line carries no stamp and
    -- is caught the same way.
    --
    -- This refusal stays as the net beneath both, for the residue the stamp
    -- cannot reach: a product whose tiers all share ONE (price, cost) -- which
    -- the unmatched-line guard deliberately lets through as unbillable-either
    -- -way -- can still be resized below what it has already billed. It is
    -- deliberately stricter than strictly necessary rather than looser.
    IF v_over > 0 THEN
      RAISE EXCEPTION
        'DRAW_TIER_OVERCONSUMED: % unit(s) already billed against this booking for % exceed what its price tiers now hold, so which tiers the earlier draws consumed can no longer be determined. This usually follows a booking revision that repriced or resized a tier after part of it was drawn. Restore the tier quantities that were in place when those units were drawn, or void and re-book the affected orders, then re-try.',
        v_over, COALESCE(v_product_name, v_product_id::text);
    END IF;

    -- Fail closed: the split must conserve quantity exactly. If the booked tiers
    -- could not absorb the requested quantity, refuse the entire draw rather
    -- than book an order that under-bills the customer.
    IF v_alloc_left <> 0 THEN
      RAISE EXCEPTION
        'DRAW_ALLOCATION_MISMATCH: % of % units for % could not be matched to a booked price tier. This usually means an existing order for this product was edited after it was drawn, which rewrites the cost snapshot the tier is recognised by. Check recent edits to orders for this quote before re-trying.',
        v_alloc_left, v_qty, COALESCE(v_product_name, v_product_id::text);
    END IF;
    -- >>>TIERSPLIT

    -- Inventory: warn (never block) on net position, then prebook the draw.
    -- Deliberately PER PRODUCT and outside the tier loop: the full drawn
    -- quantity moves exactly once no matter how many price tiers it spans.
    SELECT * INTO v_inv FROM inventory
    WHERE product_id = v_product_id AND location = 'Main Warehouse' FOR UPDATE;
    IF NOT FOUND THEN
      v_shortfalls := array_append(v_shortfalls,
        COALESCE(v_product_name, 'Unknown product') || ': need ' || v_qty || ', net position is 0 (no inventory record)');
      INSERT INTO inventory (product_id, location, quantity_available, quantity_prebooked, quantity_on_order, unit_size)
      VALUES (v_product_id, 'Main Warehouse', 0, v_qty, 0, v_unit_size);
    ELSE
      v_net_position := v_inv.quantity_available - v_inv.quantity_prebooked + COALESCE(v_inv.quantity_on_order, 0);
      IF v_net_position < v_qty THEN
        v_shortfalls := array_append(v_shortfalls,
          COALESCE(v_product_name, 'Unknown product') || ': need ' || v_qty ||
          ', net position is ' || GREATEST(v_net_position, 0) ||
          ' (on floor: ' || (v_inv.quantity_available - v_inv.quantity_prebooked) ||
          ', on order: ' || COALESCE(v_inv.quantity_on_order, 0) || ')');
      END IF;
      UPDATE inventory SET quantity_prebooked = quantity_prebooked + v_qty, updated_at = now()
      WHERE product_id = v_product_id AND location = 'Main Warehouse';
    END IF;

    INSERT INTO inventory_transactions (product_id, transaction_type, quantity, to_location,
      order_id, performed_by, notes)
    VALUES (v_product_id, 'booked', v_qty, 'Main Warehouse',
      v_order_id, v_actor, 'Pre-booked for order ' || v_order_number || ' (draw from quote ' || v_quote.quote_number || ')');

    -- Move the drawn quantity out of this quote's active holds (FIFO).
    -- Net Free = available − holds − prebooked stays constant: the quantity
    -- leaves the hold bucket and enters the prebooked bucket.
    v_to_consume := v_qty;
    FOR v_hold IN
      SELECT id, quantity FROM inventory_holds
      WHERE source_id = p_quote_id AND product_id = v_product_id AND is_active = true
      ORDER BY created_at
      FOR UPDATE
    LOOP
      EXIT WHEN v_to_consume <= 0;
      IF v_hold.quantity <= v_to_consume THEN
        UPDATE inventory_holds SET quantity = 0, is_active = false, updated_at = now()
        WHERE id = v_hold.id;
        v_to_consume := v_to_consume - v_hold.quantity;
      ELSE
        UPDATE inventory_holds SET quantity = quantity - v_to_consume, updated_at = now()
        WHERE id = v_hold.id;
        v_to_consume := 0;
      END IF;
    END LOOP;

    -- Ledger: record the draw
    INSERT INTO quote_product_draws (quote_id, product_id, quantity_drawn)
    VALUES (p_quote_id, v_product_id, v_qty)
    ON CONFLICT (quote_id, product_id)
    DO UPDATE SET quantity_drawn = quote_product_draws.quantity_drawn + EXCLUDED.quantity_drawn,
                  updated_at = now();

    -- Per-product summary for the caller. Shape unchanged on purpose: the app
    -- reads this and must not have to learn about the tier split.
    v_lines := v_lines || jsonb_build_object(
      'product_id', v_product_id,
      'product_name', v_product_name,
      'drawn', v_qty,
      'remaining', v_remaining - v_qty);

    -- OVER-DRAW (20261029110000): the extra, on its own ordinary order (one per draw).
    IF v_extra > 0 THEN
      IF v_extra_choice = 'booked' THEN
        -- The booked price of the last booked line for this product (the tier drawn last).
        SELECT qi.price_per_unit INTO v_extra_price
          FROM quote_items qi
          JOIN quote_sections qs ON qs.id = qi.section_id
         WHERE qi.quote_id = p_quote_id
           AND qi.product_id = v_product_id
           AND COALESCE(qi.total_units_needed, 0) > 0
         ORDER BY qs.sort_order DESC, qi.sort_order DESC, qi.id DESC
         LIMIT 1;
      ELSE
        -- Today's price for the quote's tier, the same rule save_quote uses for a new line.
        SELECT CASE v_quote.tier
                 WHEN 1 THEN COALESCE(p.tier1_price, 0)
                 WHEN 2 THEN COALESCE(p.tier2_price, p.tier1_price, 0)
                 ELSE COALESCE(p.tier3_price, p.tier1_price, 0)
               END
          INTO v_extra_price
          FROM products p WHERE p.id = v_product_id;
      END IF;
      SELECT current_cost INTO v_extra_cost FROM products WHERE id = v_product_id;
      IF v_extra_cost IS NULL THEN
        RAISE EXCEPTION 'COST_BASIS_REQUIRED:%', v_product_id;
      END IF;
      v_extra_cost := ROUND(v_extra_cost, 2);

      IF v_extra_order_id IS NULL THEN
        v_extra_order_number := generate_order_number();
        INSERT INTO orders (order_number, quote_id, customer_id, status, commission_split,
          total_price, total_cost, total_profit, total_margin_pct, order_date, program_notes)
        VALUES (v_extra_order_number, NULL, v_quote.customer_id, 'confirmed',
          v_quote.commission_split, 0, 0, 0, 0, (now() AT TIME ZONE 'America/Chicago')::date,
          'Taken over booking ' || v_quote.quote_number || ' (booking order ' || v_order_number || ')')
        RETURNING id INTO v_extra_order_id;
      END IF;

      v_line_total := ROUND(v_extra_price * v_extra, 2);
      v_line_cost := ROUND(v_extra_cost * v_extra, 2);
      INSERT INTO order_items (order_id, product_id, product_name,
        price_per_unit, cost_per_unit, acres,
        total_units_needed, unit_size, total_price, profit, net_margin,
        quantity_delivered, quantity_remaining, sort_order, notes,
        cost_at_time_cents, quote_item_id)
      VALUES (v_extra_order_id, v_product_id, COALESCE(v_product_name, ''),
        v_extra_price, v_extra_cost, NULL,
        v_extra, v_unit_size, v_line_total, v_line_total - v_line_cost,
        CASE WHEN v_extra_price > 0
          THEN ROUND(((v_extra_price - v_extra_cost) / v_extra_price) * 100, 2)
          ELSE 0 END,
        0, v_extra, jsonb_array_length(v_extra_lines) + 1,
        'Taken over booking ' || v_quote.quote_number || ' at '
          || CASE v_extra_choice WHEN 'booked' THEN 'the booked' ELSE 'today''s' END || ' price',
        ROUND(v_extra_cost * 100)::bigint, NULL);
      v_extra_total_price := v_extra_total_price + v_line_total;
      v_extra_total_cost := v_extra_total_cost + v_line_cost;

      -- Stock as for any order: pre-book it and warn on a shortfall (never block). No booking
      -- hold to consume and no booking ledger row: these units were never booked. The booking
      -- part above already locked or created this inventory row.
      SELECT quantity_available - quantity_prebooked + COALESCE(quantity_on_order, 0)
        INTO v_extra_net
        FROM inventory
       WHERE product_id = v_product_id AND location = 'Main Warehouse'
       FOR UPDATE;
      IF COALESCE(v_extra_net, 0) < v_extra THEN
        v_shortfalls := array_append(v_shortfalls,
          COALESCE(v_product_name, 'Unknown product') || ': need ' || v_extra ||
          ' more over the booking, net position is ' || GREATEST(COALESCE(v_extra_net, 0), 0));
      END IF;
      UPDATE inventory SET quantity_prebooked = quantity_prebooked + v_extra, updated_at = now()
       WHERE product_id = v_product_id AND location = 'Main Warehouse';
      INSERT INTO inventory_transactions (product_id, transaction_type, quantity, to_location,
        order_id, performed_by, notes)
      VALUES (v_product_id, 'booked', v_extra, 'Main Warehouse',
        v_extra_order_id, v_actor, 'Pre-booked for order ' || v_extra_order_number ||
          ' (taken over booking ' || v_quote.quote_number || ')');

      v_extra_lines := v_extra_lines || jsonb_build_object(
        'product_id', v_product_id,
        'product_name', v_product_name,
        'quantity', v_extra,
        'price_per_unit', v_extra_price,
        'price_choice', v_extra_choice);
    END IF;
  END LOOP;

  IF v_line_count = 0 THEN
    RAISE EXCEPTION 'EMPTY_DRAW: no draw lines supplied';
  END IF;

  -- OVER-DRAW (20261029110000): close out the extra order like the booking order below.
  IF v_extra_order_id IS NOT NULL THEN
    v_extra_profit := v_extra_total_price - v_extra_total_cost;
    UPDATE orders SET total_price = v_extra_total_price, total_cost = v_extra_total_cost,
      total_profit = v_extra_profit,
      total_margin_pct = CASE WHEN v_extra_total_price > 0
        THEN ROUND((v_extra_profit / v_extra_total_price) * 100, 2) ELSE 0 END
    WHERE id = v_extra_order_id;
    PERFORM _insert_commissions_for_order(
      v_extra_order_id, v_quote.customer_id, v_extra_profit,
      v_quote.commission_split, (now() AT TIME ZONE 'America/Chicago')::date
    );
    INSERT INTO financial_audit_log (operation_type, entity_type, entity_id, actor_role, new_values, total_impact_cents, description)
    VALUES (
      'quote_converted', 'order', v_extra_order_id, v_actor_role,
      jsonb_build_object(
        'quote_id', p_quote_id,
        'quote_number', v_quote.quote_number,
        'order_number', v_extra_order_number,
        'booking_order_number', v_order_number,
        'customer_id', v_quote.customer_id,
        'total_price_dollars', v_extra_total_price,
        'booking_draw', false,
        'over_booking', true,
        'lines', v_extra_lines
      ),
      ROUND(v_extra_total_price * 100)::bigint,
      'Order ' || v_extra_order_number || ' for the amount taken over booking ' || v_quote.quote_number
    );
    INSERT INTO activity_feed (event_type, description, performed_by,
      related_entity_type, related_entity_id, customer_id)
    VALUES ('order_created',
      'Order ' || v_extra_order_number || ' created for the amount taken over booking ' || v_quote.quote_number,
      v_actor, 'order', v_extra_order_id, v_quote.customer_id);
  END IF;

  v_total_profit := v_total_price - v_total_cost;
  v_total_margin_pct := CASE WHEN v_total_price > 0 THEN ROUND((v_total_profit / v_total_price) * 100, 2) ELSE 0 END;
  UPDATE orders SET total_price = v_total_price, total_cost = v_total_cost,
    total_profit = v_total_profit, total_margin_pct = v_total_margin_pct
  WHERE id = v_order_id;

  PERFORM _insert_commissions_for_order(
    v_order_id, v_quote.customer_id, v_total_profit,
    v_quote.commission_split, (now() AT TIME ZONE 'America/Chicago')::date
  );

  -- Fully drawn? Then the booking closes as 'accepted' (enforcer-legal from
  -- sent/revised) and the hold-release trigger clears any leftover holds.
  -- LAYER2 NOTE: this stays on ORDER draws only (quote_product_draws) by design
  -- — job draws are reversible, so letting them flip status to 'accepted' would
  -- require un-accepting on job cancel (a quote-lifecycle change out of scope).
  SELECT COALESCE(bool_and(COALESCE(d.quantity_drawn, 0) >= b.booked), true) INTO v_fully_drawn
  FROM (
    SELECT product_id, SUM(COALESCE(total_units_needed, 0)) AS booked
    FROM quote_items WHERE quote_id = p_quote_id
    GROUP BY product_id
  ) b
  LEFT JOIN quote_product_draws d
    ON d.quote_id = p_quote_id AND d.product_id = b.product_id
  WHERE b.booked > 0;

  IF v_fully_drawn THEN
    UPDATE quotes SET status = 'accepted', updated_at = now() WHERE id = p_quote_id;
  ELSE
    UPDATE quotes SET updated_at = now() WHERE id = p_quote_id;
  END IF;

  INSERT INTO financial_audit_log (operation_type, entity_type, entity_id, actor_role, new_values, total_impact_cents, description)
  VALUES (
    'quote_converted', 'order', v_order_id, v_actor_role,
    jsonb_build_object(
      'quote_id', p_quote_id,
      'quote_number', v_quote.quote_number,
      'order_number', v_order_number,
      'customer_id', v_quote.customer_id,
      'customer_name', COALESCE(v_customer.farm_name, 'unknown'),
      'total_price_dollars', v_total_price,
      'booking_draw', true,
      'fully_drawn', v_fully_drawn,
      'lines', v_lines,
      'inventory_warnings', to_jsonb(v_shortfalls)
    ),
    ROUND(v_total_price * 100)::bigint,
    'Drew down quote ' || v_quote.quote_number || ' to order ' || v_order_number ||
      ' for ' || COALESCE(v_customer.farm_name, 'customer') ||
      CASE WHEN v_fully_drawn THEN ' (booking now fully drawn)' ELSE ' (partial draw — booking stays open)' END ||
      CASE WHEN array_length(v_shortfalls, 1) > 0
        THEN ' (inventory shortfalls: ' || array_to_string(v_shortfalls, '; ') || ')'
        ELSE '' END
  );

  INSERT INTO activity_feed (event_type, description, performed_by,
    related_entity_type, related_entity_id, customer_id)
  VALUES ('order_created',
    'Order ' || v_order_number || ' created from booking ' || v_quote.quote_number ||
    ' for ' || COALESCE(v_customer.farm_name, 'customer') ||
    CASE WHEN v_fully_drawn THEN ' — booking fully drawn' ELSE ' — partial draw' END,
    v_actor, 'order', v_order_id, v_quote.customer_id);

  v_result := jsonb_build_object(
    'success', true, 'status', 'created',
    'order_id', v_order_id, 'order_number', v_order_number,
    'warnings', to_jsonb(v_shortfalls),
    'fully_drawn', v_fully_drawn,
    'lines', v_lines)
    -- OVER-DRAW (20261029110000): present only when an extra order was written.
    || CASE WHEN v_extra_order_id IS NULL THEN '{}'::jsonb ELSE jsonb_build_object(
         'extra_order_id', v_extra_order_id,
         'extra_order_number', v_extra_order_number,
         'extra_lines', v_extra_lines) END;

  IF p_idempotency_key IS NOT NULL THEN
    PERFORM save_idempotency(p_idempotency_key, 'draw_down_quote', v_result);
  END IF;

  RETURN v_result;
END;
$function$;

-- 9. Duplicate: a no-cost item's $0 catalog cost is valid.
CREATE OR REPLACE FUNCTION public._duplicate_quote_below_cost_impl_20260810(p_source_quote_id uuid, p_performed_by uuid, p_idempotency_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid;
  v_orig record;
  v_new_quote_id uuid;
  v_new_quote_number text;
  v_section record;
  v_new_section_id uuid;
  v_existing jsonb;
  v_result jsonb;
  v_totals record;
BEGIN
  v_actor := auth.uid();
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF p_performed_by IS NOT NULL AND p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM profiles
    WHERE id = v_actor AND is_active = true AND role IN ('admin', 'sales_rep')
  ) THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE';
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    v_existing := check_idempotency(p_idempotency_key, 'duplicate_quote');
    IF v_existing IS NOT NULL THEN RETURN v_existing; END IF;
  END IF;

  SELECT * INTO v_orig FROM quotes WHERE id = p_source_quote_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'QUOTE_NOT_FOUND'; END IF;

  IF EXISTS (
    SELECT 1
    FROM quote_items qi
    JOIN products p ON p.id = qi.product_id
    WHERE qi.quote_id = p_source_quote_id
      AND (p.current_cost IS NULL OR p.current_cost < 0 OR (p.current_cost = 0 AND NOT p.no_cost_item))
  ) THEN
    RAISE EXCEPTION 'COST_BASIS_REQUIRED: every duplicated quote line needs a validated positive current product cost';
  END IF;

  SELECT generate_quote_number() INTO v_new_quote_number;

  -- Header totals are written as 0 and settled from the copied lines below,
  -- once those lines carry today's cost.
  INSERT INTO quotes (
    quote_number, customer_id, created_by, salesman_id, tier, status,
    commission_split, total_price, total_cost, total_profit,
    total_margin_pct, valid_days, expires_at,
    header_notes, footer_notes
  ) VALUES (
    v_new_quote_number,
    v_orig.customer_id,
    v_actor,
    -- SALES REP (PR 3): the new-quote rule, not the source's rep.
    public._quote_new_rep_20270426(v_actor, v_orig.customer_id),
    v_orig.tier,
    'draft',
    v_orig.commission_split,
    0, 0, 0, 0,
    COALESCE(v_orig.valid_days, 15),
    now() + (COALESCE(v_orig.valid_days, 15) || ' days')::interval,
    v_orig.header_notes,
    v_orig.footer_notes
  ) RETURNING id INTO v_new_quote_id;

  FOR v_section IN
    SELECT * FROM quote_sections WHERE quote_id = p_source_quote_id ORDER BY sort_order
  LOOP
    INSERT INTO quote_sections (
      quote_id, section_name, sort_order, section_notes
    ) VALUES (
      v_new_quote_id,
      v_section.section_name,
      v_section.sort_order,
      v_section.section_notes
    ) RETURNING id INTO v_new_section_id;

    -- cost_at_quote_cents is deliberately NOT supplied: the BEFORE INSERT
    -- trigger stamps today's catalog cost, and current_cost/profit/net_margin
    -- below are derived from that same number so the row cannot disagree with
    -- its own snapshot. The passthrough GUC is never armed here.
    INSERT INTO quote_items (
      quote_id, section_id, product_id, sort_order, notes,
      price_per_unit, price_override, current_cost, suggested_rate, actual_rate,
      rate_unit, oz_per_acre, price_per_acre, acres,
      total_units_needed, unit_size, profit, total_price, net_margin,
      calc_mode, price_unit
    )
    SELECT
      v_new_quote_id,
      v_new_section_id,
      qi.product_id, qi.sort_order, qi.notes,
      qi.price_per_unit, qi.price_override,
      p.current_cost,
      qi.suggested_rate, qi.actual_rate,
      qi.rate_unit, qi.oz_per_acre, qi.price_per_acre, qi.acres,
      qi.total_units_needed, qi.unit_size,
      -- Same boundary as save_quote: the copied (already settled) line total
      -- minus the settled extended cost, so a duplicate reconciles with the
      -- reports and with what save_quote would write. (Codex round 33.)
      COALESCE(qi.total_price, 0) - ROUND(p.current_cost * COALESCE(qi.total_units_needed, 0), 2),
      qi.total_price,
      CASE
        WHEN COALESCE(qi.total_price, 0) > 0
          THEN ROUND((COALESCE(qi.total_price, 0)
                      - ROUND(p.current_cost * COALESCE(qi.total_units_needed, 0), 2))
                     / qi.total_price * 100, 2)
        ELSE 0
      END,
      qi.calc_mode, qi.price_unit
    FROM quote_items qi
    JOIN products p ON p.id = qi.product_id
    WHERE qi.quote_id = p_source_quote_id AND qi.section_id = v_section.id
    ORDER BY qi.sort_order;
  END LOOP;

  -- Settle the header from the rows just written, the same way save_quote does.
  SELECT
    COALESCE(SUM(total_price), 0) AS total_price,
    -- Settle each line's extended cost to cents BEFORE summing, matching the
    -- per-line profit boundary above. Summing raw current_cost * quantity let
    -- sub-cent extended costs into quotes.total_cost, so the header identity
    -- (revenue - cost = profit) broke on fractional quantities and the fraction
    -- rode into versions and conversion. (Codex round 41.)
    COALESCE(SUM(ROUND(current_cost * total_units_needed, 2)), 0) AS total_cost,
    COALESCE(SUM(profit), 0) AS total_profit
  INTO v_totals
  FROM quote_items
  WHERE quote_id = v_new_quote_id;

  UPDATE quotes SET
    total_price = v_totals.total_price,
    total_cost = v_totals.total_cost,
    total_profit = v_totals.total_profit,
    total_margin_pct = CASE
      WHEN v_totals.total_price > 0
        THEN ROUND(v_totals.total_profit / v_totals.total_price * 100, 2)
      ELSE 0
    END
  WHERE id = v_new_quote_id;

  INSERT INTO activity_feed (
    event_type, description, performed_by,
    related_entity_type,
    related_entity_id,
    customer_id
  ) VALUES (
    'quote_created',
    'Quote ' || v_new_quote_number || ' duplicated from ' || v_orig.quote_number,
    v_actor, 'quote', v_new_quote_id, v_orig.customer_id
  );

  v_result := jsonb_build_object(
    'status', 'duplicated',
    'quote_id', v_new_quote_id,
    'quote_number', v_new_quote_number
  );

  IF p_idempotency_key IS NOT NULL THEN
    PERFORM save_idempotency(p_idempotency_key, 'duplicate_quote', v_result);
  END IF;

  RETURN v_result;
END;
$function$;

-- 10. Restore: a no-cost item's version line carries a valid $0 cost (every such line postdates the mark).
CREATE OR REPLACE FUNCTION public._restore_quote_version_owner_impl(p_quote_id uuid, p_version_id uuid, p_performed_by uuid, p_idempotency_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_snapshot jsonb;
  v_section jsonb;
  v_item jsonb;
  v_section_id uuid;
  v_version_number integer;
  v_actor uuid;
  v_drawn_guard record; -- drawn-version guard (20260611120100)
BEGIN
  -- Strict-actor auth (function previously had NO auth check). Before idempotency.
  v_actor := auth.uid();
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF p_performed_by IS NOT NULL AND p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM profiles WHERE id = v_actor AND is_active = true
      AND role IN ('admin', 'sales_rep')
  ) THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE';
  END IF;

  -- Idempotency check — operation-scoped so a key minted for a different operation
  -- can't short-circuit a legitimate restore (was: matched idempotency_key alone).
  IF p_idempotency_key IS NOT NULL THEN
    PERFORM 1 FROM idempotency_keys
      WHERE idempotency_key = p_idempotency_key
        AND operation = 'restore_quote_version';
    IF FOUND THEN
      RETURN jsonb_build_object('status', 'duplicate', 'message', 'Already processed');
    END IF;
  END IF;

  -- Get snapshot data
  SELECT snapshot_data, version_number INTO v_snapshot, v_version_number
  FROM quote_versions
  WHERE id = p_version_id AND quote_id = p_quote_id;

  IF v_snapshot IS NULL THEN
    RAISE EXCEPTION 'Version not found: %', p_version_id;
  END IF;

  -- Preserve the newer live restore safeguard from
  -- 20260812011000_restore_quote_version_whole_cent_money. This pricing
  -- migration re-emits the same owner implementation to add quote-time cost
  -- snapshots, so it must reject non-finite constrained money before the first
  -- destructive restore write rather than silently replacing that live guard.
  IF (v_snapshot->'quote'->>'total_price')::numeric::text IN ('NaN', 'Infinity', '-Infinity') THEN
    RAISE EXCEPTION 'QUOTE_SNAPSHOT_MONEY_NOT_FINITE: field quotes.total_price in version % is non-finite', p_version_id;
  END IF;
  IF (v_snapshot->'quote'->>'total_profit')::numeric::text IN ('NaN', 'Infinity', '-Infinity') THEN
    RAISE EXCEPTION 'QUOTE_SNAPSHOT_MONEY_NOT_FINITE: field quotes.total_profit in version % is non-finite', p_version_id;
  END IF;
  FOR v_section IN SELECT * FROM jsonb_array_elements(v_snapshot->'sections')
  LOOP
    FOR v_item IN SELECT * FROM jsonb_array_elements(v_section->'items')
    LOOP
      IF (v_item->>'profit')::numeric::text IN ('NaN', 'Infinity', '-Infinity') THEN
        RAISE EXCEPTION 'QUOTE_SNAPSHOT_MONEY_NOT_FINITE: field quote_items.profit in version % is non-finite', p_version_id;
      END IF;
      IF (v_item->>'total_price')::numeric::text IN ('NaN', 'Infinity', '-Infinity') THEN
        RAISE EXCEPTION 'QUOTE_SNAPSHOT_MONEY_NOT_FINITE: field quote_items.total_price in version % is non-finite', p_version_id;
      END IF;
    END LOOP;
  END LOOP;

  -- PROVENANCE: refuse the restore outright if this booking has been drawn.
  --
  -- order_items.quote_item_id records which booked quote line each drawn order
  -- line was billed from. This migration makes that FK NO ACTION DEFERRABLE
  -- INITIALLY DEFERRED so an ordinary save_quote edit -- which deletes and
  -- reinserts the SAME ids -- keeps the stamp. A version RESTORE is different:
  -- it rebuilds the quote from a snapshot and mints a brand-new id for every
  -- line (the INSERT below names no id column), so the old ids never come back
  -- and every stamp would dangle at COMMIT.
  --
  -- An earlier draft RELEASED the stamps here (UPDATE ... SET quote_item_id =
  -- NULL) instead of refusing. Codex review 2026-08-19 found that silently
  -- overbills, and it was REPRODUCED on PostgreSQL 17.6: two 0.5-unit lines at
  -- $1.01, draw 0.5, restore to a single 1-unit version, draw the rest -- the
  -- customer is billed $1.02 against a booking whose own arithmetic says
  -- $1.01. Releasing the stamp discards the telescoping rounding basis, and
  -- DRAW_MIXED_TIER_UNMATCHED_LINE cannot catch it because that guard only
  -- fires when the product carries MORE THAN ONE distinct (price, cost) -- and
  -- after the restore it carries exactly one. The release also fired
  -- after_order_items_change -> trg_recalc_order_totals, which locks the order
  -- row while this function already holds the quote row, crossing the lock
  -- order that cancel/void takes.
  --
  -- So restore fails CLOSED instead.
  --
  -- SCOPE, STATED ACCURATELY -- an earlier draft of this comment called the
  -- guard "narrow: only a booking actually drawn into an order is blocked".
  -- That was wrong, and Codex review 2026-08-19 caught it. The join below is
  -- UNFILTERED by order status, so the real rule is: once a booking has EVER
  -- been drawn, it can never restore a version again -- even if every draw
  -- order was afterwards cancelled or voided, the quantity returned to
  -- quote_product_draws and the booking reopened. Those reversed order_items
  -- rows are retained for audit and still carry their stamp, so the join stays
  -- true forever.
  --
  -- That over-breadth is DELIBERATE and Mason accepted it on 2026-08-20 rather
  -- than narrow it. Narrowing means letting a reversed line past the guard,
  -- and its stamp would then dangle at COMMIT exactly as before -- so restore
  -- would have to RELEASE the stamps on those dead lines. Releasing is
  -- money-neutral for them (a voided line is filtered out of billed_stamped and
  -- v_unmatched entirely, and a cancelled line contributes only its delivered
  -- quantity, which is zero here), but it puts back an UPDATE on order_items,
  -- which fires after_order_items_change -> trg_recalc_order_totals and locks
  -- the order row under the quote lock. That is the deadlock this rework just
  -- removed. Trading a rare capability for a reintroduced lock cycle is the
  -- wrong trade, so the limitation is recorded instead of fixed.
  --
  -- Recorded in docs/manual/KNOWN_ISSUES.md and pinned by a regression case in
  -- scripts/smoke/smoke-restore-version-drawn-guard.sql, so a later narrowing
  -- has to change the recorded decision consciously rather than by accident.
  --
  -- What is unaffected: a booking never drawn restores freely, and editing the
  -- quote directly still works on ANY booking, because save_quote reuses the
  -- same line ids and the deferred FK keeps the stamps.
  --
  -- Doing this properly -- carrying the line-level billing basis across a
  -- restore so the money stays exact -- means giving restore a real identity
  -- mapping from snapshot lines to live lines. That is the same missing
  -- capability QUOTE_ITEM_AMBIGUOUS_COST is about, and it gets its own PR.
  IF EXISTS (
    SELECT 1
    FROM order_items oi
    JOIN quote_items qi ON qi.id = oi.quote_item_id
    WHERE qi.quote_id = p_quote_id
  ) THEN
    RAISE EXCEPTION 'QUOTE_RESTORE_BLOCKED_BY_DRAW: this booking has already been drawn down into an order, so restoring an earlier version would change what the customer has already been billed. Edit the quote directly instead -- ordinary edits are still allowed and keep the billing history intact.'
      USING ERRCODE = 'P0001';
  END IF;

  -- Delete existing sections (cascades to items via ON DELETE CASCADE)
  DELETE FROM quote_sections WHERE quote_id = p_quote_id;

  -- Restore quote-level fields. Bracket the status write with the admin override so
  -- the enforcer permits restore->revised from any source state (accepted/declined/etc.).
  PERFORM set_config('app.admin_override', 'true', true);
  UPDATE quotes SET
    header_notes = v_snapshot->'quote'->>'header_notes',
    footer_notes = v_snapshot->'quote'->>'footer_notes',
    -- Historical snapshots may predate the live whole-cent constraints from
    -- 20260810151000. Normalize the replay boundary so restoring one cannot
    -- fail or reintroduce fractional stored money.
    total_price = ROUND((v_snapshot->'quote'->>'total_price')::numeric, 2),
    total_cost = ROUND((v_snapshot->'quote'->>'total_cost')::numeric, 2),
    total_profit = ROUND((v_snapshot->'quote'->>'total_profit')::numeric, 2),
    total_margin_pct = (v_snapshot->'quote'->>'total_margin_pct')::numeric,
    -- PRICE LOCK (20261027040000): a rewind also puts back the version's customer (when that
    -- customer still exists) and tier, so a rewound quote matches the version as sent.
    customer_id = COALESCE(
      (SELECT c.id FROM customers c WHERE c.id = NULLIF(v_snapshot->'quote'->>'customer_id', '')::uuid),
      customer_id),
    tier = COALESCE(NULLIF(v_snapshot->'quote'->>'tier', '')::integer, tier),
    status = 'revised',
    updated_at = now()
  WHERE id = p_quote_id;
  PERFORM set_config('app.admin_override', 'false', true);

  -- SNAPSHOT<<< arm the trusted passthrough for this transaction so the rows
  -- reinserted below carry the version's own quote-time cost. Same mechanism
  -- save_quote uses: transaction-local, so a PostgREST caller cannot set it.
  PERFORM set_config('crx.quote_cost_snapshot_passthrough', '1', true);
  -- >>>SNAPSHOT

  -- Restore sections and items from snapshot
  FOR v_section IN SELECT * FROM jsonb_array_elements(v_snapshot->'sections')
  LOOP
    INSERT INTO quote_sections (quote_id, section_name, sort_order, section_notes, section_header_notes, needed_by_date, field_id)
    VALUES (
      p_quote_id,
      v_section->>'section_name',
      (v_section->>'sort_order')::integer,
      v_section->>'section_notes',
      v_section->>'section_header_notes',
      (v_section->>'needed_by_date')::date,
      -- PRICE LOCK (20261027040000): a rewind keeps the section's field when the version
      -- recorded it and the field still exists for the quote's (restored) customer.
      (SELECT f.id FROM fields f
        WHERE f.id = NULLIF(v_section->>'field_id', '')::uuid
          AND f.customer_id = (SELECT q.customer_id FROM quotes q WHERE q.id = p_quote_id))
    )
    RETURNING id INTO v_section_id;

    FOR v_item IN SELECT * FROM jsonb_array_elements(v_section->'items')
    LOOP
      IF NULLIF(v_item->>'current_cost', '') IS NULL
         OR (v_item->>'current_cost')::numeric < 0
         OR ((v_item->>'current_cost')::numeric = 0
             AND NOT public._is_no_cost_item(NULLIF(v_item->>'product_id', '')::uuid)) THEN
        RAISE EXCEPTION 'COST_BASIS_REQUIRED:%', v_item->>'product_id';
      END IF;
      -- PRICE LOCK (20261027040000): a version that recorded its line ids restores each line
      -- under its own id with its own manual price, so the rewound quote still matches the
      -- version as sent. An id already in use (impossible after the delete above) gets a new one.
      INSERT INTO quote_items (
        id, price_override,
        quote_id, section_id, product_id, sort_order, notes,
        price_per_unit, current_cost, suggested_rate, actual_rate, rate_unit,
        oz_per_acre, price_per_acre, acres, total_units_needed, unit_size,
        profit, total_price, net_margin, calc_mode, price_unit,
        cost_at_quote_cents -- SNAPSHOT
      )
      VALUES (
        CASE WHEN NULLIF(v_item->>'quote_item_id', '') IS NOT NULL
              AND NOT EXISTS (SELECT 1 FROM quote_items WHERE id = (v_item->>'quote_item_id')::uuid)
          THEN (v_item->>'quote_item_id')::uuid
          ELSE gen_random_uuid() END,
        (v_item->>'price_override')::numeric,
        p_quote_id, v_section_id,
        (v_item->>'product_id')::uuid,
        (v_item->>'sort_order')::integer,
        v_item->>'notes',
        (v_item->>'price_per_unit')::numeric,
        (v_item->>'current_cost')::numeric,
        v_item->>'suggested_rate',
        (v_item->>'actual_rate')::numeric,
        v_item->>'rate_unit',
        (v_item->>'oz_per_acre')::numeric,
        (v_item->>'price_per_acre')::numeric,
        (v_item->>'acres')::numeric,
        (v_item->>'total_units_needed')::numeric,
        v_item->>'unit_size',
        ROUND((v_item->>'profit')::numeric, 2),
        ROUND((v_item->>'total_price')::numeric, 2),
        (v_item->>'net_margin')::numeric,
        v_item->>'calc_mode',
        v_item->>'price_unit',
        -- SNAPSHOT: the version stored the cost this quote was priced with.
        -- Without it the BEFORE INSERT trigger stamps todays catalog cost, and
        -- the next ordinary save preserves that stamp and recomputes the line
        -- from it, silently repricing the restored version.
        --
        -- A version without a positive historical basis is rejected above.
        -- Unknown money must not become a real zero-cost quote line.
        ROUND((v_item->>'current_cost')::numeric * 100)::bigint
      );
    END LOOP;
  END LOOP;

  -- SNAPSHOT<<< disarm immediately once the reinsert loop closes.
  PERFORM set_config('crx.quote_cost_snapshot_passthrough', '0', true);
  -- >>>SNAPSHOT

  -- BEGIN drawn-version guard (20260611120100)
  -- Codex round-2 MED (2026-06-11): a restore must never under-book the drawn
  -- ledger (quote_product_draws deliberately survives the section delete +
  -- re-insert above). Validates the FINAL persisted quote_items — the same
  -- invariant, token, and block shape as save_quote's drawn-product guard
  -- (20260610184230). A violation rolls back the entire restore atomically,
  -- including the section DELETE.
  -- LAYER2<<< drawn guard counts ORDER + JOB draws (§6.5 / Codex round-2 P1).
  SELECT
    COALESCE(p.product_name, d.product_id::text) AS product_name,
    d.quantity_drawn,
    COALESCE(b.booked, 0) AS new_booked
  INTO v_drawn_guard
  FROM (
    SELECT product_id, SUM(qty) AS quantity_drawn
    FROM (
      SELECT product_id, quantity_drawn AS qty FROM quote_product_draws WHERE quote_id = p_quote_id AND quantity_drawn > 0
      UNION ALL
      SELECT product_id, quantity_drawn AS qty FROM job_product_draws WHERE quote_id = p_quote_id AND quantity_drawn > 0
    ) x
    GROUP BY product_id
  ) d
  LEFT JOIN (
    SELECT product_id, SUM(COALESCE(total_units_needed, 0)) AS booked
    FROM quote_items
    WHERE quote_id = p_quote_id
    GROUP BY product_id
  ) b ON b.product_id = d.product_id
  LEFT JOIN products p ON p.id = d.product_id
  WHERE d.quantity_drawn > 0
    AND COALESCE(b.booked, 0) < d.quantity_drawn
  ORDER BY d.quantity_drawn - COALESCE(b.booked, 0) DESC, d.product_id
  LIMIT 1;
  -- >>>LAYER2
  IF FOUND THEN
    IF v_drawn_guard.new_booked <= 0 THEN
      RAISE EXCEPTION 'BOOKING_OVERDRAWN: cannot restore this version — it removes %, which already has % drawn',
        v_drawn_guard.product_name, v_drawn_guard.quantity_drawn;
    END IF;
    RAISE EXCEPTION 'BOOKING_OVERDRAWN: cannot restore this version — % would fall below its already-drawn % (restored total would be %)',
      v_drawn_guard.product_name, v_drawn_guard.quantity_drawn, v_drawn_guard.new_booked;
  END IF;
  -- END drawn-version guard (20260611120100)

  -- BEGIN planned-hold + job-reservation sync (20260611132115 + Layer2 A3.12)
  -- Codex round-2 #3: restores rewrite quote_items wholesale — rebuild the
  -- planned reservation (booked − drawn) to match the restored state.
  -- LAYER2-CHAN (push-gate #C): a restore that changes booked quantity must ALSO
  -- re-sync the quote's ACTIVE jobs (draws + shed holds), exactly as save_quote now
  -- does — else a restored-larger booking leaves stale job draws and reopens balance
  -- the job still needs. _sync_quote_job_reservations rebuilds the jobs THEN calls
  -- _sync_planned_holds itself (strict superset). Was: PERFORM _sync_planned_holds(...).
  PERFORM _sync_quote_job_reservations(p_quote_id, v_actor);
  -- END planned-hold + job-reservation sync

  -- Save idempotency key (result stored as a valid jsonb object — was a bare ::text UUID).
  IF p_idempotency_key IS NOT NULL THEN
    INSERT INTO idempotency_keys (idempotency_key, operation, result)
    VALUES (p_idempotency_key, 'restore_quote_version', jsonb_build_object('quote_id', p_quote_id))
    ON CONFLICT (idempotency_key) DO NOTHING;
  END IF;

  RETURN jsonb_build_object(
    'status', 'restored',
    'restored_from_version', v_version_number,
    'quote_id', p_quote_id
  );
END;
$function$;

-- 11. Job transfer pricing: a no-cost item has a known $0 cost.
CREATE OR REPLACE FUNCTION public._job_transfer_line_price_20270207(
  p_product_id uuid, p_product_name text, p_quantity numeric, p_job_unit text, p_price_per_unit_cents bigint,
  OUT o_quantity numeric, OUT o_unit text, OUT o_unit_price_cents bigint, OUT o_cost_cents bigint,
  OUT o_exact_qty numeric, OUT o_exact_cents numeric, OUT o_exact_cost_cents numeric
)
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_name text := COALESCE(NULLIF(btrim(p_product_name), ''), 'A chemical');
  v_cost numeric;
  v_cost_cents bigint;
  v_sold text;
  v_form text;
  v_unit text;
  v_suggest numeric;
BEGIN
  -- Cost, sold unit and form from one locked product row: the same row the wall reads, unchanged until the line is
  -- written (FOR SHARE).
  SELECT p.current_cost, NULLIF(btrim(p.inventory_unit), ''), p.product_form
    INTO v_cost, v_sold, v_form
    FROM public.products p WHERE p.id = p_product_id FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'PRODUCT_NOT_FOUND' USING ERRCODE = 'P0001';
  END IF;
  IF p_quantity IS NULL OR p_quantity::text IN ('NaN', 'Infinity', '-Infinity') OR p_quantity <= 0 THEN
    RAISE EXCEPTION 'JOB_LINE_QUANTITY_INVALID: % has no quantity on this job that can be recorded. Nothing was invoiced; correct the job''s quantity first.', v_name USING ERRCODE = 'P0001';
  END IF;
  -- Spellings are folded the way job completion folds them (normalize_rate_unit: 'fl. oz', 'gallons', 'lbs' ...),
  -- except that a fluid-ounce spelling stays 'fl oz' (so a dry product never reads it as a dry ounce) and a per-area
  -- unit ('/ac', 'per acre': Sol round 3) is never a quantity.
  IF NULLIF(btrim(p_job_unit), '') IS NOT NULL AND position('/' IN public.unit_fold_invisible(p_job_unit)) = 0
     AND lower(public.unit_fold_invisible(p_job_unit)) !~ '\mper\M' AND v_sold IS NOT NULL THEN
    v_unit := CASE
      WHEN public.normalize_rate_unit(p_job_unit) = 'oz' AND lower(btrim(p_job_unit)) ~ '^(fl|fluid)' THEN 'fl oz'
      ELSE COALESCE(public.normalize_rate_unit(p_job_unit), btrim(p_job_unit)) END;
    -- A job unit equal to the sold unit ("g" on a product stocked by the g) is used as-is (Codex App). Sol round 6:
    -- any other metric unit is not converted, because job completion deducts it from stock unconverted; it reaches
    -- field_app_priced_quantity, which returns NULL for it, so it stops by name below.
    o_exact_qty := CASE
      WHEN lower(v_unit) = lower(v_sold) THEN p_quantity
      ELSE public.field_app_priced_quantity(p_quantity, v_unit, v_sold, v_form) END;
  END IF;
  -- Mason, 2026-11-22 ("Stop and name it").
  IF o_exact_qty IS NULL OR o_exact_qty <= 0 THEN
    RAISE EXCEPTION 'JOB_LINE_UNIT_UNCONVERTIBLE: % is recorded on this job in "%", which can''t be converted to the unit it is sold in ("%"). Nothing was invoiced; correct the unit on the job or the product first.', v_name, COALESCE(btrim(p_job_unit), ''), COALESCE(v_sold, 'not set') USING ERRCODE = 'P0001';
  END IF;
  IF v_cost IS NULL OR v_cost::text IN ('NaN', 'Infinity', '-Infinity') OR v_cost < 0 OR (v_cost = 0 AND NOT public._is_no_cost_item(p_product_id)) OR v_cost <> round(v_cost, 2) THEN
    RAISE EXCEPTION 'JOB_LINE_COST_MISSING: % has no cost recorded. Nothing was invoiced; an admin must set the product''s cost first.', v_name USING ERRCODE = 'P0001';
  END IF;
  v_cost_cents := round(v_cost * 100)::bigint;
  o_exact_cents := p_quantity * COALESCE(p_price_per_unit_cents, 0);
  -- Sol round 4: the line books today's catalog cost per sold unit, as field-application invoices do and the wall
  -- checks; a job's saved cost may be per a different unit than its quantity ("fl. oz" against a per-Gal cost) or $0.
  o_exact_cost_cents := v_cost_cents * o_exact_qty;
  o_cost_cents := v_cost_cents;
  -- Exact, before any rounding: the agreed amount must cover the cost of the whole quantity. Never states the cost
  -- (cost is admin-only, 2026-10-15). No override (Mason, 2026-11-21).
  IF o_exact_cents < v_cost_cents * o_exact_qty THEN
    RAISE EXCEPTION 'JOB_LINE_BELOW_COST: % is priced below its cost on this job. Nothing was invoiced; its price must be corrected before this job can be invoiced.', v_name USING ERRCODE = 'P0001';
  END IF;
  -- At or above cost exactly, so the nearest whole cent per sold unit is too (the cost is whole cents).
  o_unit_price_cents := round(o_exact_cents / o_exact_qty)::bigint;
  o_quantity := round(o_exact_qty, 4);
  o_unit := v_sold;
  -- Taha's review: the quantity is exact, so only the job price, which comes to a fraction of a cent per sold unit,
  -- moves the amount; name both units and, when it is whole cents, the nearest job price at or above this one.
  IF o_quantity = o_exact_qty AND o_quantity < 100000000
     AND abs(public.safe_cents_qty(o_unit_price_cents, o_quantity) - o_exact_cents) > 50 THEN
    v_suggest := ceil(o_exact_cents / o_exact_qty) * o_exact_qty / p_quantity;
    RAISE EXCEPTION 'JOB_LINE_PRICE_NOT_WHOLE_CENTS: % is priced per "%" on this job, which comes to a fraction of a cent per "%" (the unit it is sold in), and rounding that changes the line by more than $0.50. Nothing was invoiced; change the job price per "%" so it converts to whole cents per "%"%.',
      v_name, btrim(p_job_unit), v_sold, btrim(p_job_unit), v_sold,
      CASE WHEN v_suggest = round(v_suggest) THEN ' (for example $' || to_char(v_suggest / 100, 'FM999999999990.00') || ')' ELSE '' END
      USING ERRCODE = 'P0001';
  END IF;
  -- Mason, 2026-11-22 ("Allow up to 50c"): the line stores 4 decimals; refuse when that moves its amount or booked cost
  -- by more than 50 cents, bills a priced line at $0, or does not fit the column.
  IF o_quantity <= 0 OR o_quantity >= 100000000
     OR abs(public.safe_cents_qty(o_unit_price_cents, o_quantity) - o_exact_cents) > 50
     OR abs(public.safe_cents_qty(o_cost_cents, o_quantity) - o_exact_cost_cents) > 50
     OR (o_exact_cents > 0 AND public.safe_cents_qty(o_unit_price_cents, o_quantity) = 0) THEN
    RAISE EXCEPTION 'JOB_LINE_ROUNDING: % can''t be recorded to 4 decimals in % without its amount changing by more than $0.50. Nothing was invoiced; record this product in a smaller sold unit first.', v_name, v_sold USING ERRCODE = 'P0001';
  END IF;
END;
$function$;

-- 12. Admins read the mark beside the cost (browser roles have no column grant on it).
CREATE OR REPLACE FUNCTION public.get_admin_cost_fields(p_table text, p_ids uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path = public, pg_temp
AS $function$
DECLARE
  v_out jsonb;
BEGIN
  -- Cost and margin are admin-only (Mason, 2026-10-15).
  PERFORM public.require_admin();
  IF p_ids IS NULL OR cardinality(p_ids) = 0 THEN
    RETURN '{}'::jsonb;
  END IF;
  IF cardinality(p_ids) > 5000 THEN
    RAISE EXCEPTION 'COST_FIELDS_TOO_MANY_IDS: ask for at most 5000 rows at a time';
  END IF;

  CASE p_table
    WHEN 'products' THEN
      SELECT jsonb_object_agg(t.id, jsonb_build_object(
               'current_cost', t.current_cost, 'cost_updated_date', t.cost_updated_date,
               'no_cost_eligible', t.no_cost_eligible,
               'no_cost_item', t.no_cost_item, 'no_cost_item_reason', t.no_cost_item_reason,
               'no_cost_item_marked_by', t.no_cost_item_marked_by, 'no_cost_item_marked_at', t.no_cost_item_marked_at,
               'tier1_margin', t.tier1_margin, 'tier2_margin', t.tier2_margin, 'tier3_margin', t.tier3_margin,
               'tier1_gross_margin', t.tier1_gross_margin, 'tier2_gross_margin', t.tier2_gross_margin,
               'tier3_gross_margin', t.tier3_gross_margin))
        INTO v_out FROM public.products t WHERE t.id = ANY(p_ids);
    WHEN 'quotes' THEN
      SELECT jsonb_object_agg(t.id, jsonb_build_object(
               'total_cost', t.total_cost, 'total_profit', t.total_profit, 'total_margin_pct', t.total_margin_pct))
        INTO v_out FROM public.quotes t WHERE t.id = ANY(p_ids);
    WHEN 'quote_items' THEN
      SELECT jsonb_object_agg(t.id, jsonb_build_object(
               'current_cost', t.current_cost, 'profit', t.profit, 'net_margin', t.net_margin,
               'cost_at_quote_cents', t.cost_at_quote_cents))
        INTO v_out FROM public.quote_items t WHERE t.id = ANY(p_ids);
    WHEN 'orders' THEN
      -- (discount) a sale's profit and margin are net of the standing discount on its live invoices, as the P&L
      -- counts it. orders.total_profit itself is unchanged: commission reads it (commission after the discount is
      -- its own change).
      SELECT jsonb_object_agg(t.id, jsonb_build_object(
               'total_cost', t.total_cost,
               'total_profit', t.total_profit + d.cents,
               -- margin on what is billed after the discount (Luna MED)
               'total_margin_pct', CASE WHEN t.total_price + d.cents > 0
                                        THEN ROUND((t.total_profit + d.cents) / (t.total_price + d.cents) * 100, 2)
                                        WHEN d.cents < 0 THEN 0   -- discounted to nothing billed (Sol MED)
                                        ELSE t.total_margin_pct END))
        INTO v_out
        FROM public.orders t
        CROSS JOIN LATERAL (SELECT public._order_standing_discount_20270109(t.id) AS cents) d
       WHERE t.id = ANY(p_ids);
    WHEN 'order_items' THEN
      SELECT jsonb_object_agg(t.id, jsonb_build_object(
               'cost_per_unit', t.cost_per_unit, 'profit', t.profit, 'net_margin', t.net_margin,
               'cost_at_time_cents', t.cost_at_time_cents))
        INTO v_out FROM public.order_items t WHERE t.id = ANY(p_ids);
    WHEN 'invoices' THEN
      SELECT jsonb_object_agg(t.id, jsonb_build_object('total_cost_cents', t.total_cost_cents))
        INTO v_out FROM public.invoices t WHERE t.id = ANY(p_ids);
    WHEN 'invoice_items' THEN
      SELECT jsonb_object_agg(t.id, jsonb_build_object(
               'cost_cents', t.cost_cents, 'return_credit_cogs_cents', t.return_credit_cogs_cents))
        INTO v_out FROM public.invoice_items t WHERE t.id = ANY(p_ids);
    WHEN 'jobs' THEN
      SELECT jsonb_object_agg(t.id, jsonb_build_object('total_cost_cents', t.total_cost_cents))
        INTO v_out FROM public.jobs t WHERE t.id = ANY(p_ids);
    WHEN 'job_chemicals' THEN
      SELECT jsonb_object_agg(t.id, jsonb_build_object('cost_per_unit_cents', t.cost_per_unit_cents,
               'catalog_cost_per_line_unit_dollars', (t.catalog_cost_stock_cents * t.catalog_cost_factor * 0.01)::text))
        INTO v_out FROM public.job_chemicals t WHERE t.id = ANY(p_ids);
    WHEN 'purchase_orders' THEN
      SELECT jsonb_object_agg(t.id, jsonb_build_object('total_cost', t.total_cost, 'total_cost_cents', t.total_cost_cents))
        INTO v_out FROM public.purchase_orders t WHERE t.id = ANY(p_ids);
    WHEN 'purchase_order_items' THEN
      SELECT jsonb_object_agg(t.id, jsonb_build_object('unit_cost', t.unit_cost, 'unit_cost_cents', t.unit_cost_cents))
        INTO v_out FROM public.purchase_order_items t WHERE t.id = ANY(p_ids);
    WHEN 'blend_ticket_products' THEN
      SELECT jsonb_object_agg(t.id, jsonb_build_object('unit_cost_cents', t.unit_cost_cents))
        INTO v_out FROM public.blend_ticket_products t WHERE t.id = ANY(p_ids);
    WHEN 'commissions' THEN
      SELECT jsonb_object_agg(t.id, jsonb_build_object('order_profit', t.order_profit))
        INTO v_out FROM public.commissions t WHERE t.id = ANY(p_ids);
    ELSE
      RAISE EXCEPTION 'COST_FIELDS_UNKNOWN_TABLE: %', p_table;
  END CASE;

  RETURN COALESCE(v_out, '{}'::jsonb);
END;
$function$
;

-- 13. Postflight: every existing product is ineligible (only products added from now on can be no-cost items).
DO $eligible$
BEGIN
  IF EXISTS (SELECT 1 FROM public.products WHERE no_cost_eligible OR no_cost_item) THEN
    RAISE EXCEPTION 'NO_COST_ITEM_POSTFLIGHT: an existing product is eligible or marked';
  END IF;
END
$eligible$;

-- 14. Postflight: the internal helpers stay private, and the browser roles cannot read, write or reference any
--     of the four mark columns directly.
DO $postflight$
DECLARE
  v_role text;
  v_column text;
  v_privilege text;
  v_missed text;
BEGIN
  IF has_function_privilege('authenticated', 'public._is_no_cost_item(uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'public._is_no_cost_item(uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public._enforce_no_cost_item_line()', 'EXECUTE')
     OR has_function_privilege('anon', 'public._enforce_no_cost_item_line()', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public._end_no_cost_eligibility()', 'EXECUTE')
     OR has_function_privilege('anon', 'public._end_no_cost_eligibility()', 'EXECUTE')
     OR has_function_privilege('anon', 'public.mark_product_no_cost_item(uuid,text,text)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.mark_product_no_cost_item(uuid,text,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'NO_COST_ITEM_POSTFLIGHT: unexpected function privileges';
  END IF;
  FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    FOREACH v_column IN ARRAY ARRAY['no_cost_eligible', 'no_cost_item', 'no_cost_item_reason', 'no_cost_item_marked_by', 'no_cost_item_marked_at'] LOOP
      FOREACH v_privilege IN ARRAY ARRAY['SELECT', 'INSERT', 'UPDATE', 'REFERENCES'] LOOP
        IF has_column_privilege(v_role, 'public.products', v_column, v_privilege) THEN
          RAISE EXCEPTION 'NO_COST_ITEM_POSTFLIGHT: % has % on products.%', v_role, v_privilege, v_column;
        END IF;
      END LOOP;
    END LOOP;
  END LOOP;
  -- Every table that points at a product either ends eligibility or is named here as product setup, the pricing
  -- tools' own record (a non-zero cost or price ends eligibility on the product itself), or the detail of a line
  -- whose own table is covered.
  SELECT string_agg(c.relname, ', ' ORDER BY c.relname) INTO v_missed
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
     AND c.relname <> ALL (ARRAY['products', 'inventory', 'label_draft_targets', 'ingredient_map',
       'cmp_reference_generics', 'cmp_copy_overrides', 'integrity_negative_baseline', 'watchdog_flags',
       'cost_history', 'pricing_change_set_rows', 'pricing_change_set_preview_rows', 'pricing_change_set_warnings',
       'pricing_workbook_export_rows',
       'blend_ticket_product_weights', 'delivery_item_brands', 'invoice_dash_rup_keeps',
       'invoice_line_brand_rup_captures', 'job_loader_worksheet_weights', 'job_product_epa',
       -- The product's own catalog, label, rate and pricing setup. Each is named, so a new product_ table must be classified too.
       'product_brands', 'product_change_history', 'product_cost_basis', 'product_cost_basis_change_rows',
       'product_cost_basis_rollout', 'product_info_change_set_rows', 'product_label_drafts',
       'product_margin_floor_changes', 'product_margin_floors', 'product_parent_copy_passes',
       'product_parent_cost_reference', 'product_parent_members', 'product_rate_correction_passes', 'product_rate_events',
       'product_size_net_weight_state', 'product_size_net_weight_values', 'product_supplier_links',
       'product_weight_events'])
     AND (EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conrelid = c.oid AND k.contype = 'f'
                     AND k.confrelid = 'public.products'::regclass)
          OR EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
                        AND (a.attname = 'product_id' OR a.attname LIKE '%\_product\_id')
                        -- A column that links to another table (a blend ticket's own product line) names no product.
                        AND NOT EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conrelid = c.oid AND k.contype = 'f'
                                           AND a.attnum = ANY (k.conkey) AND k.confrelid <> 'public.products'::regclass)))
     AND NOT EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid = c.oid
                        AND t.tgname = 'zzzz_crx_end_no_cost_eligibility' AND t.tgenabled IN ('O', 'A'));
  IF v_missed IS NOT NULL THEN
    RAISE EXCEPTION 'NO_COST_ITEM_POSTFLIGHT: product records that do not end eligibility: %', v_missed;
  END IF;
END
$postflight$;
