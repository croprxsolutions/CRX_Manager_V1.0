-- idempotency-body-check: exempt
-- Why exempt: split_product_stock replays from product_stock_splits.idempotency_key (UNIQUE, append-only) rather than
-- check_idempotency, because the shared cache expires and an expired key could repeat a stock move (plan-contract challenge, 2026-12-01);
-- it still saves its receipt with save_idempotency last, in the same transaction, as tote fill does. The key is required,
-- checked under an advisory lock before any write, and recorded with the move.
--
-- Split stock for real products (contract: docs/plans/2026-12-01-split-stock-real-products-CONTRACT.md).
--
-- Moves whole containers of stock at Main Warehouse from one product size to another whose brand list contains,
-- or is contained by, the source's (shared Gen Blazer <-> Player-only). Admins and Office only (Mason, 2026-12-01).
-- Two signed `transferred` ledger rows plus one append-only product_stock_splits row; no PO, receipt, bill, order,
-- invoice, cost or application record changes. The staging-only pilot functions (20270409160000) are left alone.
--
-- ROLLBACK: scripts/smoke/product-stock-split-reverse.sql drops the two functions, the helpers and the table only if
-- the table is empty; recorded splits are reversed by splitting back, never by deleting rows.

-- ---------------------------------------------------------------------------------------------
-- Record table
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.product_stock_splits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_product_id uuid NOT NULL REFERENCES public.products(id) ON DELETE RESTRICT,
  target_product_id uuid NOT NULL REFERENCES public.products(id) ON DELETE RESTRICT,
  containers integer NOT NULL CHECK (containers >= 1),
  quantity numeric NOT NULL CHECK (quantity > 0 AND quantity < 'Infinity'::numeric),
  stock_unit text NOT NULL,
  lot_number text CHECK (lot_number IS NULL OR (lot_number = btrim(lot_number) AND lot_number <> '' AND length(lot_number) <= 100)),
  reason text NOT NULL CHECK (reason = btrim(reason) AND reason <> '' AND length(reason) <= 1000),
  source_before numeric NOT NULL,
  source_after numeric NOT NULL,
  target_before numeric NOT NULL,
  target_after numeric NOT NULL,
  out_transaction_id uuid NOT NULL UNIQUE REFERENCES public.inventory_transactions(id) ON DELETE RESTRICT,
  in_transaction_id uuid NOT NULL UNIQUE REFERENCES public.inventory_transactions(id) ON DELETE RESTRICT,
  idempotency_key text NOT NULL UNIQUE,
  request_fingerprint text NOT NULL,
  performed_by uuid NOT NULL REFERENCES public.profiles(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (source_product_id <> target_product_id),
  CHECK (source_after = source_before - quantity AND target_after = target_before + quantity)
);
ALTER TABLE public.product_stock_splits OWNER TO postgres;
CREATE INDEX product_stock_splits_source_idx ON public.product_stock_splits (source_product_id, created_at DESC);
CREATE INDEX product_stock_splits_target_idx ON public.product_stock_splits (target_product_id, created_at DESC);
COMMENT ON TABLE public.product_stock_splits IS
  'One row per Split stock move between two product sizes at Main Warehouse. Written only by split_product_stock; append-only. Quantities in the shared stock unit.';

ALTER TABLE public.product_stock_splits ENABLE ROW LEVEL SECURITY;
CREATE POLICY product_stock_splits_select ON public.product_stock_splits
  FOR SELECT TO authenticated USING ((SELECT public.is_admin()) OR (SELECT public.is_office()));
REVOKE ALL ON TABLE public.product_stock_splits FROM PUBLIC, anon, authenticated, service_role, metabase_ro;
GRANT SELECT ON TABLE public.product_stock_splits TO authenticated;

CREATE FUNCTION public.refuse_product_stock_split_mutation() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $function$
BEGIN
  RAISE EXCEPTION 'PRODUCT_STOCK_SPLITS_ARE_APPEND_ONLY';
END;
$function$;
ALTER FUNCTION public.refuse_product_stock_split_mutation() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.refuse_product_stock_split_mutation() FROM PUBLIC, anon, authenticated, service_role, metabase_ro;
CREATE TRIGGER product_stock_splits_append_only
  BEFORE UPDATE OR DELETE ON public.product_stock_splits
  FOR EACH ROW EXECUTE FUNCTION public.refuse_product_stock_split_mutation();
CREATE TRIGGER product_stock_splits_no_truncate
  BEFORE TRUNCATE ON public.product_stock_splits
  FOR EACH STATEMENT EXECUTE FUNCTION public.refuse_product_stock_split_mutation();

-- ---------------------------------------------------------------------------------------------
-- Private helpers (no grants)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION public._product_stock_split_actor() RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $function$
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF NOT (public.is_admin() OR public.is_office()) THEN
    RAISE EXCEPTION 'STOCK_SPLIT_ROLE_REQUIRED: only admins and Office may split stock';
  END IF;
  RETURN auth.uid();
END;
$function$;
ALTER FUNCTION public._product_stock_split_actor() OWNER TO postgres;
REVOKE ALL ON FUNCTION public._product_stock_split_actor() FROM PUBLIC, anon, authenticated, service_role, metabase_ro;

-- Active brands of a product's parent as `name|EPA registration` (lower-cased, EPA spaces removed), sorted; NULL when the
-- size has no active parent. A brand without an EPA number is kept as `name|no-epa:<parent id>`, so it matches only
-- itself (a size of the same parent), never another parent's brand, and is never silently dropped (live: all 156 have one).
CREATE FUNCTION public._product_stock_split_brands(p_product_id uuid) RETURNS text[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $function$
  SELECT COALESCE(array_agg(DISTINCT lower(btrim(b.brand_name)) || '|' || COALESCE(NULLIF(lower(regexp_replace(COALESCE(b.epa_registration, ''), '\s', '', 'g')), ''), 'no-epa:' || b.parent_id::text)
                             ORDER BY lower(btrim(b.brand_name)) || '|' || COALESCE(NULLIF(lower(regexp_replace(COALESCE(b.epa_registration, ''), '\s', '', 'g')), ''), 'no-epa:' || b.parent_id::text))
                    FILTER (WHERE b.id IS NOT NULL AND NULLIF(btrim(b.brand_name), '') IS NOT NULL), '{}'::text[])
    FROM public.product_parent_members m
    JOIN public.product_parents p ON p.id = m.parent_id AND p.is_active
    LEFT JOIN public.product_parent_brands b ON b.parent_id = m.parent_id AND b.status = 'active'
   WHERE m.product_id = p_product_id
  HAVING count(*) > 0;
$function$;
ALTER FUNCTION public._product_stock_split_brands(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public._product_stock_split_brands(uuid) FROM PUBLIC, anon, authenticated, service_role, metabase_ro;

-- NULL when stock may move between the two sizes as catalogued; otherwise the named refusal.
CREATE FUNCTION public._product_stock_split_pair_refusal(p_source uuid, p_target uuid) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $function$
DECLARE
  s public.products%ROWTYPE;
  t public.products%ROWTYPE;
  sb text[];
  tb text[];
BEGIN
  IF p_source IS NULL OR p_target IS NULL THEN RETURN 'STOCK_SPLIT_PRODUCT_REQUIRED: choose both products'; END IF;
  IF p_source = p_target THEN RETURN 'STOCK_SPLIT_SAME_PRODUCT: choose a different product'; END IF;
  SELECT * INTO s FROM public.products WHERE id = p_source;
  IF NOT FOUND THEN RETURN 'STOCK_SPLIT_PRODUCT_NOT_FOUND'; END IF;
  SELECT * INTO t FROM public.products WHERE id = p_target;
  IF NOT FOUND THEN RETURN 'STOCK_SPLIT_PRODUCT_NOT_FOUND'; END IF;
  IF s.is_active IS NOT TRUE OR t.is_active IS NOT TRUE THEN
    RETURN 'STOCK_SPLIT_INACTIVE: both products must be active';
  END IF;
  IF s.product_form IS NULL OR s.product_form NOT IN ('liquid', 'dry') OR t.product_form IS DISTINCT FROM s.product_form THEN
    RETURN 'STOCK_SPLIT_FORM: both products must be the same liquid or dry form';
  END IF;
  -- Unknown never matches unknown: every packaging field must be known and equal.
  IF NULLIF(btrim(s.inventory_unit), '') IS NULL OR NULLIF(btrim(s.container_unit), '') IS NULL
     OR NULLIF(btrim(s.container_type), '') IS NULL OR s.container_size IS NULL
     OR NOT (s.container_size > 0 AND s.container_size < 'Infinity'::numeric)
     OR lower(btrim(s.container_unit)) <> lower(btrim(s.inventory_unit))
     OR lower(btrim(t.inventory_unit)) IS DISTINCT FROM lower(btrim(s.inventory_unit))
     OR lower(btrim(t.container_unit)) IS DISTINCT FROM lower(btrim(s.container_unit))
     OR lower(btrim(t.container_type)) IS DISTINCT FROM lower(btrim(s.container_type))
     OR t.container_size IS DISTINCT FROM s.container_size
     -- Whole-item stock (Ea/Unit, _assert_whole_item_quantity) needs a whole container, or a split would leave a fraction.
     OR (lower(btrim(s.inventory_unit)) IN ('ea', 'unit') AND s.container_size <> trunc(s.container_size)) THEN
    RETURN 'STOCK_SPLIT_PACKAGING: both products must be stocked in the same unit and the same container';
  END IF;
  sb := public._product_stock_split_brands(p_source);
  tb := public._product_stock_split_brands(p_target);
  IF sb IS NULL OR tb IS NULL OR cardinality(sb) = 0 OR cardinality(tb) = 0 THEN
    RETURN 'STOCK_SPLIT_BRANDS_REQUIRED: both products need an active parent with at least one active brand';
  END IF;
  IF NOT (tb <@ sb OR sb <@ tb) THEN
    RETURN 'STOCK_SPLIT_BRANDS_DIFFER: one product''s brands (name and EPA number) must include all of the other''s';
  END IF;
  RETURN NULL;
END;
$function$;
ALTER FUNCTION public._product_stock_split_pair_refusal(uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public._product_stock_split_pair_refusal(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role, metabase_ro;

-- A product's signed history total, by the stock-matches-history rule (sweep predicate and reconciliation.ts),
-- and its row count. The five historical prebook-only `adjusted` rows are skipped as there.
CREATE FUNCTION public._product_stock_split_history(p_product_id uuid, OUT total numeric, OUT row_count bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $function$
  SELECT COALESCE(SUM(CASE
           WHEN t.id IN ('14880dd6-9324-4a6e-a1fb-f951b87ad090', '23a36a20-db16-42a1-8346-ba9bd97894eb',
                         'd6b92523-5bc2-43d5-a566-2b8399596a9b', '86fc5133-776e-463c-ac6b-f67bbf1f76ae',
                         '386a1ce0-1cf7-422e-86f9-55cd105cc93f') THEN 0
           WHEN t.transaction_type IN ('received', 'cancelled_delivery_reversal', 'void_delivery_reversal') THEN abs(t.quantity)
           WHEN t.transaction_type IN ('delivered', 'job_applied') THEN -abs(t.quantity)
           WHEN t.transaction_type = 'field_load' AND t.from_location IS NOT NULL THEN -abs(t.quantity)
           WHEN t.transaction_type = 'field_load' AND t.to_location IS NOT NULL THEN abs(t.quantity)
           WHEN t.transaction_type IN ('adjusted', 'transferred', 'returned', 'tote_fill_out', 'tote_fill_in') THEN t.quantity
           ELSE 0 END), 0),
         count(*)
    FROM public.inventory_transactions t
   WHERE t.product_id = p_product_id;
$function$;
ALTER FUNCTION public._product_stock_split_history(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public._product_stock_split_history(uuid) FROM PUBLIC, anon, authenticated, service_role, metabase_ro;

-- The split as it would be recorded now; raises a named refusal for anything that may not move.
-- split_product_stock compares this, under its locks, with what the user confirmed.
CREATE FUNCTION public._product_stock_split_preview(p_source uuid, p_target uuid, p_containers integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $function$
DECLARE
  v_refusal text;
  s public.products%ROWTYPE;
  t public.products%ROWTYPE;
  v_qty numeric;
  v_src public.inventory%ROWTYPE;
  v_tgt_before numeric;
  v_holds numeric;
  v_free numeric;
  v_hist record;
  v_tgt_hist record;
  v_stock numeric;
  v_result jsonb;
BEGIN
  v_refusal := public._product_stock_split_pair_refusal(p_source, p_target);
  IF v_refusal IS NOT NULL THEN RAISE EXCEPTION '%', v_refusal; END IF;
  IF p_containers IS NULL OR p_containers < 1 THEN
    RAISE EXCEPTION 'STOCK_SPLIT_CONTAINERS_INVALID: move one or more whole containers';
  END IF;
  SELECT * INTO s FROM public.products WHERE id = p_source;
  SELECT * INTO t FROM public.products WHERE id = p_target;
  v_qty := trim_scale(p_containers * s.container_size);

  SELECT * INTO v_src FROM public.inventory WHERE product_id = p_source AND location = 'Main Warehouse';
  IF NOT FOUND OR v_src.quantity_available IS NULL THEN
    RAISE EXCEPTION 'STOCK_SPLIT_NO_STOCK: "%" has no stock at Main Warehouse', s.product_name;
  END IF;
  v_tgt_before := COALESCE((SELECT quantity_available FROM public.inventory
                             WHERE product_id = p_target AND location = 'Main Warehouse'), 0);
  -- Today's free stock, the hold writer's formula (_create_inventory_hold_intent_impl_20260905).
  SELECT COALESCE(SUM(quantity), 0) INTO v_holds FROM public.inventory_holds
   WHERE product_id = p_source AND is_active = true
     AND (expires_at IS NULL OR expires_at >= (now() AT TIME ZONE 'America/Chicago')::date);
  v_free := v_src.quantity_available - COALESCE(v_src.quantity_prebooked, 0) - v_holds;
  IF v_qty > v_free THEN
    RAISE EXCEPTION 'STOCK_SPLIT_NOT_FREE: only % % of "%" is free (on hand % less % booked and % held)',
      trim_scale(GREATEST(v_free, 0)), s.inventory_unit, s.product_name, trim_scale(v_src.quantity_available),
      trim_scale(COALESCE(v_src.quantity_prebooked, 0)), trim_scale(v_holds);
  END IF;
  -- A count in progress adds its saved variance to on-hand when completed, so it would undo or double the move.
  -- A count opened while a split is running is safe: saving a counted line re-reads on-hand FOR SHARE (20270203120000),
  -- so it waits for the split and compares with the new balance.
  IF EXISTS (SELECT 1 FROM public.cycle_count_items i JOIN public.cycle_counts c ON c.id = i.cycle_count_id
              WHERE c.status = 'in_progress' AND i.product_id IN (p_source, p_target)) THEN
    RAISE EXCEPTION 'STOCK_SPLIT_COUNT_OPEN: finish or cancel the stock count that includes these products first';
  END IF;
  -- Each product's stock must already equal its history, so the move keeps the stock-matches-history sweep clean.
  SELECT * INTO v_hist FROM public._product_stock_split_history(p_source);
  SELECT * INTO v_tgt_hist FROM public._product_stock_split_history(p_target);
  v_stock := (SELECT COALESCE(SUM(quantity_available), 0) FROM public.inventory WHERE product_id = p_source);
  IF abs(v_stock - v_hist.total) > 0.01 THEN
    RAISE EXCEPTION 'STOCK_SPLIT_HISTORY_MISMATCH: "%"''s stock (%) does not match its history (%); a stock count cannot fix this, so ask an admin to correct its stock history first',
      s.product_name, trim_scale(v_stock), trim_scale(v_hist.total);
  END IF;
  v_stock := (SELECT COALESCE(SUM(quantity_available), 0) FROM public.inventory WHERE product_id = p_target);
  IF abs(v_stock - v_tgt_hist.total) > 0.01 THEN
    RAISE EXCEPTION 'STOCK_SPLIT_HISTORY_MISMATCH: "%"''s stock (%) does not match its history (%); a stock count cannot fix this, so ask an admin to correct its stock history first',
      t.product_name, trim_scale(v_stock), trim_scale(v_tgt_hist.total);
  END IF;

  v_result := jsonb_build_object(
    'source_product_id', s.id, 'source_name', s.product_name,
    'target_product_id', t.id, 'target_name', t.product_name,
    'source_parent_id', (SELECT parent_id FROM public.product_parent_members WHERE product_id = s.id),
    'target_parent_id', (SELECT parent_id FROM public.product_parent_members WHERE product_id = t.id),
    'source_brands', to_jsonb(public._product_stock_split_brands(s.id)),
    'target_brands', to_jsonb(public._product_stock_split_brands(t.id)),
    'stock_unit', s.inventory_unit, 'container_size', trim_scale(s.container_size),
    'container_unit', s.container_unit, 'container_type', s.container_type,
    'containers', p_containers, 'quantity', v_qty,
    'source_before', trim_scale(v_src.quantity_available), 'source_after', trim_scale(v_src.quantity_available - v_qty),
    'source_prebooked', trim_scale(COALESCE(v_src.quantity_prebooked, 0)), 'source_held', trim_scale(v_holds),
    'source_free_before', trim_scale(v_free),
    'target_before', trim_scale(v_tgt_before), 'target_after', trim_scale(v_tgt_before + v_qty),
    'source_history_rows', v_hist.row_count, 'target_history_rows', v_tgt_hist.row_count);
  -- Catalog cost is admin-only (get_admin_cost_fields); Office sees the move without it.
  IF public.is_admin() THEN
    v_result := v_result || jsonb_build_object(
      'source_cost_cents', round(s.current_cost * 100)::bigint,
      'target_cost_cents', round(t.current_cost * 100)::bigint,
      'value_change_cents', CASE WHEN s.current_cost IS NULL OR t.current_cost IS NULL THEN NULL
                                 ELSE round(v_qty * (t.current_cost - s.current_cost) * 100)::bigint END);
  END IF;
  -- The writer compares this hash, not the numbers, so a browser that rounds a long decimal still matches.
  RETURN v_result || jsonb_build_object('preview_hash', encode(sha256(convert_to(v_result::text, 'UTF8')), 'hex'));
END;
$function$;
ALTER FUNCTION public._product_stock_split_preview(uuid, uuid, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public._product_stock_split_preview(uuid, uuid, integer) FROM PUBLIC, anon, authenticated, service_role, metabase_ro;

CREATE FUNCTION public._product_stock_split_receipt(p_row public.product_stock_splits) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $function$
  SELECT jsonb_build_object('split_id', p_row.id, 'source_product_id', p_row.source_product_id,
    'target_product_id', p_row.target_product_id, 'containers', p_row.containers, 'quantity', p_row.quantity,
    'stock_unit', p_row.stock_unit, 'lot_number', p_row.lot_number,
    'source_after', p_row.source_after, 'target_after', p_row.target_after,
    'out_transaction_id', p_row.out_transaction_id, 'in_transaction_id', p_row.in_transaction_id,
    'created_at', p_row.created_at);
$function$;
ALTER FUNCTION public._product_stock_split_receipt(public.product_stock_splits) OWNER TO postgres;
REVOKE ALL ON FUNCTION public._product_stock_split_receipt(public.product_stock_splits) FROM PUBLIC, anon, authenticated, service_role, metabase_ro;

-- ---------------------------------------------------------------------------------------------
-- Public functions
-- ---------------------------------------------------------------------------------------------

-- Without a target: the sizes this product's stock may move to. With target and containers: the full preview.
CREATE FUNCTION public.preview_product_stock_split(p_source_product_id uuid, p_target_product_id uuid DEFAULT NULL,
  p_containers integer DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $function$
BEGIN
  PERFORM public._product_stock_split_actor();
  IF p_target_product_id IS NULL THEN
    RETURN jsonb_build_object('targets', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('product_id', p.id, 'product_name', p.product_name)
                       ORDER BY lower(p.product_name), p.id)
        FROM public.products p
       WHERE p.is_active AND p.id <> p_source_product_id
         AND p.id IN (SELECT product_id FROM public.product_parent_members)
         AND public._product_stock_split_pair_refusal(p_source_product_id, p.id) IS NULL), '[]'::jsonb));
  END IF;
  RETURN public._product_stock_split_preview(p_source_product_id, p_target_product_id, p_containers);
END;
$function$;
ALTER FUNCTION public.preview_product_stock_split(uuid, uuid, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.preview_product_stock_split(uuid, uuid, integer) FROM PUBLIC, anon, authenticated, service_role, metabase_ro;
GRANT EXECUTE ON FUNCTION public.preview_product_stock_split(uuid, uuid, integer) TO authenticated;

CREATE FUNCTION public.split_product_stock(p_source_product_id uuid, p_target_product_id uuid, p_containers integer,
  p_lot_number text, p_reason text, p_expected jsonb, p_idempotency_key text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $function$
DECLARE
  v_actor uuid := public._product_stock_split_actor();
  v_reason text;
  v_lot text;
  v_fp text;
  v_existing public.product_stock_splits%ROWTYPE;
  v_now jsonb;
  v_qty numeric;
  v_unit text;
  v_out uuid;
  v_in uuid;
  v_note text;
  v_row public.product_stock_splits%ROWTYPE;
BEGIN
  IF p_idempotency_key IS NULL OR p_idempotency_key !~ '[^[:space:]]' OR p_idempotency_key COLLATE "C" ~ '[^!-~]'
     OR length(p_idempotency_key) > 200 THEN
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED: split_product_stock requires p_idempotency_key';
  END IF;
  v_reason := public._product_parent_reason(p_reason, 'reason', true);
  v_lot := NULLIF(btrim(COALESCE(p_lot_number, '')), '');
  IF length(v_lot) > 100 THEN RAISE EXCEPTION 'LOT_TOO_LONG: keep the lot number to 100 characters'; END IF;
  v_fp := encode(sha256(convert_to(jsonb_build_object('source', p_source_product_id, 'target', p_target_product_id,
    'containers', p_containers, 'lot', v_lot, 'reason', v_reason)::text, 'UTF8')), 'hex');

  -- An identical retry sent while the first is still running waits here, then finds the saved row.
  PERFORM pg_advisory_xact_lock(hashtext('crx.product_stock_split:' || p_idempotency_key));
  -- check_idempotency's own key lock (20260714230000), taken before any row lock, so a same-key call to another
  -- operation waits here instead of deadlocking, and save_idempotency refuses it.
  PERFORM pg_advisory_xact_lock(hashtextextended('crx:idempotency:' || p_idempotency_key, 0));
  SELECT * INTO v_existing FROM public.product_stock_splits WHERE idempotency_key = p_idempotency_key;
  IF FOUND THEN
    IF v_existing.performed_by IS DISTINCT FROM v_actor OR v_existing.request_fingerprint IS DISTINCT FROM v_fp THEN
      RAISE EXCEPTION 'IDEMPOTENCY_PAYLOAD_MISMATCH';
    END IF;
    RETURN public._product_stock_split_receipt(v_existing) || jsonb_build_object('replayed', true);
  END IF;

  IF p_expected IS NULL OR jsonb_typeof(p_expected) <> 'object' OR jsonb_typeof(p_expected->'preview_hash') IS DISTINCT FROM 'string' THEN
    RAISE EXCEPTION 'STOCK_SPLIT_PREVIEW_REQUIRED: send the preview you confirmed';
  END IF;
  -- The checks after the locks need fresh statement snapshots, as in move_product_size.
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'STOCK_SPLIT_READ_COMMITTED_REQUIRED' USING ERRCODE = '55000';
  END IF;
  -- Parents (brand edits and size moves lock them), then products, then stock rows: the tote fill and
  -- move_product_size order. Holds and orders lock the same Main Warehouse stock rows.
  PERFORM 1 FROM public.product_parents
   WHERE id IN (SELECT parent_id FROM public.product_parent_members
                 WHERE product_id IN (p_source_product_id, p_target_product_id))
   ORDER BY id FOR UPDATE;
  PERFORM 1 FROM public.products WHERE id IN (p_source_product_id, p_target_product_id) ORDER BY id FOR SHARE;
  -- A size's first stock row; any refusal below rolls it back with everything else.
  INSERT INTO public.inventory (product_id, location, quantity_available)
    SELECT p.id, 'Main Warehouse', 0 FROM public.products p WHERE p.id = p_target_product_id
    ON CONFLICT (product_id, location) DO NOTHING;
  PERFORM 1 FROM public.inventory
   WHERE product_id IN (p_source_product_id, p_target_product_id) AND location = 'Main Warehouse'
   ORDER BY product_id FOR UPDATE;
  -- Access is checked again after the waits, so a user switched off meanwhile cannot post; the profile lock makes
  -- a deactivation that lands after this check wait for the split to commit.
  PERFORM 1 FROM public.profiles WHERE id = v_actor FOR SHARE;
  IF public._product_stock_split_actor() IS DISTINCT FROM v_actor THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;

  v_now := public._product_stock_split_preview(p_source_product_id, p_target_product_id, p_containers);
  IF v_now->>'preview_hash' IS DISTINCT FROM p_expected->>'preview_hash' THEN
    RAISE EXCEPTION 'STOCK_SPLIT_PREVIEW_CHANGED: stock, bookings, brands or products changed since the preview; preview again'
      USING DETAIL = v_now::text;
  END IF;
  v_qty := (v_now->>'quantity')::numeric;
  v_unit := v_now->>'stock_unit';
  v_note := format('Split stock: %s x %s %s %s (%s %s) from %s to %s', p_containers, v_now->>'container_size',
    v_now->>'container_unit', v_now->>'container_type', v_qty, v_unit, v_now->>'source_name', v_now->>'target_name')
    || COALESCE(', lot ' || v_lot, '') || ': ' || v_reason;

  UPDATE public.inventory SET quantity_available = quantity_available - v_qty, updated_at = now()
   WHERE product_id = p_source_product_id AND location = 'Main Warehouse';
  UPDATE public.inventory SET quantity_available = quantity_available + v_qty, updated_at = now()
   WHERE product_id = p_target_product_id AND location = 'Main Warehouse';
  INSERT INTO public.inventory_transactions (product_id, transaction_type, quantity, from_location, performed_by, notes)
  VALUES (p_source_product_id, 'transferred', -v_qty, 'Main Warehouse', v_actor, v_note)
  RETURNING id INTO v_out;
  INSERT INTO public.inventory_transactions (product_id, transaction_type, quantity, to_location, performed_by, notes)
  VALUES (p_target_product_id, 'transferred', v_qty, 'Main Warehouse', v_actor, v_note)
  RETURNING id INTO v_in;
  INSERT INTO public.product_stock_splits (source_product_id, target_product_id, containers, quantity, stock_unit,
    lot_number, reason, source_before, source_after, target_before, target_after, out_transaction_id,
    in_transaction_id, idempotency_key, request_fingerprint, performed_by, created_at)
  VALUES (p_source_product_id, p_target_product_id, p_containers, v_qty, v_unit, v_lot, v_reason,
    (v_now->>'source_before')::numeric, (v_now->>'source_after')::numeric,
    (v_now->>'target_before')::numeric, (v_now->>'target_after')::numeric,
    -- Stamped after the stock-row locks, so it is later than any receipt or return those locks waited for.
    v_out, v_in, p_idempotency_key, v_fp, v_actor, clock_timestamp())
  RETURNING * INTO v_row;

  IF (SELECT quantity_available FROM public.inventory WHERE product_id = p_source_product_id AND location = 'Main Warehouse')
       IS DISTINCT FROM v_row.source_after
     OR (SELECT quantity_available FROM public.inventory WHERE product_id = p_target_product_id AND location = 'Main Warehouse')
       IS DISTINCT FROM v_row.target_after THEN
    RAISE EXCEPTION 'STOCK_SPLIT_RECONCILIATION_FAILED';
  END IF;
  -- Also in the shared cache, as tote fill does: it refuses this key on any other operation. Replays read the
  -- record table above, which never expires.
  PERFORM public.save_idempotency(p_idempotency_key, 'split_product_stock',
    jsonb_build_object('actor_id', v_actor, 'request_fingerprint', v_fp,
      'response', public._product_stock_split_receipt(v_row)));
  -- Never expires, like the split record that owns the key, so no other operation can ever reuse it.
  UPDATE public.idempotency_keys SET expires_at = 'infinity'
   WHERE idempotency_key = p_idempotency_key AND operation = 'split_product_stock';
  RETURN public._product_stock_split_receipt(v_row) || jsonb_build_object('replayed', false);
END;
$function$;
ALTER FUNCTION public.split_product_stock(uuid, uuid, integer, text, text, jsonb, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.split_product_stock(uuid, uuid, integer, text, text, jsonb, text) FROM PUBLIC, anon, authenticated, service_role, metabase_ro;
GRANT EXECUTE ON FUNCTION public.split_product_stock(uuid, uuid, integer, text, text, jsonb, text) TO authenticated;

-- ---------------------------------------------------------------------------------------------
-- No undoing a receipt or a received return after a split (Mason, 2026-12-02: "Strict block for #2835")
-- ---------------------------------------------------------------------------------------------
-- A split does not record which receipt's units it moved, so taking a receipt or a received return back off a
-- product is refused once ANY stock has been split OUT of that product since the stock came in. Splitting back does
-- not clear it; staff correct the stock with a stock adjustment instead. Both callers already hold the product's
-- Main Warehouse stock row; locking it here also covers a raw delete, so a split cannot slip in between.

-- NULL when nothing was split out of the product since p_since; otherwise the first such split, for the message.
CREATE FUNCTION public._product_stock_split_still_out(p_product_id uuid, p_since timestamptz) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $function$
  SELECT format('%s %s of "%s" was split to "%s"', trim_scale(s.quantity), s.stock_unit, src.product_name, o.product_name)
    FROM public.product_stock_splits s
    JOIN public.products o ON o.id = s.target_product_id
    JOIN public.products src ON src.id = s.source_product_id
   WHERE s.source_product_id = p_product_id AND s.created_at >= p_since
   ORDER BY s.created_at, s.id
   LIMIT 1;
$function$;
ALTER FUNCTION public._product_stock_split_still_out(uuid, timestamptz) OWNER TO postgres;
REVOKE ALL ON FUNCTION public._product_stock_split_still_out(uuid, timestamptz) FROM PUBLIC, anon, authenticated, service_role, metabase_ro;

-- Receipt reversal deletes the receiving record (reverse_receiving_record, or a raw delete through its delete trigger).
CREATE FUNCTION public._product_stock_split_guard_receipt_reversal() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $function$
DECLARE
  v_out text;
BEGIN
  IF OLD.storage_location = 'Main Warehouse' THEN
    PERFORM 1 FROM public.inventory WHERE product_id = OLD.product_id AND location = 'Main Warehouse' FOR UPDATE;
    -- The earlier of the two times, so a back-dated receipt never hides a split.
    v_out := public._product_stock_split_still_out(OLD.product_id, LEAST(OLD.received_at, OLD.created_at));
    IF v_out IS NOT NULL THEN
      RAISE EXCEPTION 'STOCK_SPLIT_REVERSE_BLOCKED: % after this receipt, so it can no longer be reversed; correct the stock with a stock adjustment, or ask an admin', v_out;
    END IF;
  END IF;
  RETURN OLD;
END;
$function$;
ALTER FUNCTION public._product_stock_split_guard_receipt_reversal() OWNER TO postgres;
REVOKE ALL ON FUNCTION public._product_stock_split_guard_receipt_reversal() FROM PUBLIC, anon, authenticated, service_role, metabase_ro;
CREATE TRIGGER product_stock_split_guard_receipt_reversal
  BEFORE DELETE ON public.receiving_records
  FOR EACH ROW EXECUTE FUNCTION public._product_stock_split_guard_receipt_reversal();

-- Cancelling a received return takes its restocked items back off Main Warehouse (cancel_return), then sets the status.
CREATE FUNCTION public._product_stock_split_guard_return_cancel() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $function$
DECLARE
  v_product uuid;
  v_out text;
BEGIN
  FOR v_product IN SELECT DISTINCT ri.product_id FROM public.return_items ri
                    WHERE ri.return_id = OLD.id AND ri.restocked AND ri.product_id IS NOT NULL
                    ORDER BY ri.product_id LOOP
    PERFORM 1 FROM public.inventory WHERE product_id = v_product AND location = 'Main Warehouse' FOR UPDATE;
    v_out := public._product_stock_split_still_out(v_product, COALESCE(OLD.received_at, '-infinity'::timestamptz));
    IF v_out IS NOT NULL THEN
      RAISE EXCEPTION 'STOCK_SPLIT_REVERSE_BLOCKED: % after this return was received, so it can no longer be cancelled; correct the stock with a stock adjustment, or ask an admin', v_out;
    END IF;
  END LOOP;
  RETURN NEW;
END;
$function$;
ALTER FUNCTION public._product_stock_split_guard_return_cancel() OWNER TO postgres;
REVOKE ALL ON FUNCTION public._product_stock_split_guard_return_cancel() FROM PUBLIC, anon, authenticated, service_role, metabase_ro;
CREATE TRIGGER product_stock_split_guard_return_cancel
  BEFORE UPDATE OF status ON public.returns
  FOR EACH ROW WHEN (OLD.status = 'received' AND NEW.status = 'cancelled')
  EXECUTE FUNCTION public._product_stock_split_guard_return_cancel();

-- Reversing a completed stock count takes each counted line's variance back off its stock row
-- (reverse_completed_cycle_count, which locks those rows first), then sets the count completed -> cancelled.
-- Strict block extended here (Mason, 2026-12-02: "Yes, extend it"): a Main Warehouse line whose count ADDED
-- stock is refused once any stock was split out of that product since the count completed.
CREATE FUNCTION public._product_stock_split_guard_count_reversal() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $function$
DECLARE
  v_product uuid;
  v_out text;
BEGIN
  FOR v_product IN SELECT DISTINCT cci.product_id FROM public.cycle_count_items cci
                     JOIN public.inventory i ON i.id = cci.inventory_id AND i.location = 'Main Warehouse'
                    WHERE cci.cycle_count_id = OLD.id AND cci.is_counted AND cci.variance > 0
                    ORDER BY cci.product_id LOOP
    PERFORM 1 FROM public.inventory WHERE product_id = v_product AND location = 'Main Warehouse' FOR UPDATE;
    v_out := public._product_stock_split_still_out(v_product, COALESCE(OLD.completed_at, '-infinity'::timestamptz));
    IF v_out IS NOT NULL THEN
      RAISE EXCEPTION 'STOCK_SPLIT_REVERSE_BLOCKED: % after this count was completed, so it can no longer be reversed; correct the stock with a stock adjustment, or ask an admin', v_out;
    END IF;
  END LOOP;
  RETURN NEW;
END;
$function$;
ALTER FUNCTION public._product_stock_split_guard_count_reversal() OWNER TO postgres;
REVOKE ALL ON FUNCTION public._product_stock_split_guard_count_reversal() FROM PUBLIC, anon, authenticated, service_role, metabase_ro;
CREATE TRIGGER product_stock_split_guard_count_reversal
  BEFORE UPDATE OF status ON public.cycle_counts
  FOR EACH ROW WHEN (OLD.status = 'completed' AND NEW.status = 'cancelled')
  EXECUTE FUNCTION public._product_stock_split_guard_count_reversal();

NOTIFY pgrst, 'reload schema';
