-- Reverse of 20270430120000_split_stock_lock_order_and_single_feed_line.sql. Run as one transaction.
-- Puts back split_product_stock as 20270416060000_product_stock_split.sql defined it (no advisory lock 73492009, no early
-- count check, stock updates before the ledger rows and the split record) and trg_inventory_significant_change as it was
-- live before (no split skip). The trigger function's EXECUTE stays revoked from everyone on purpose (a trigger needs none). No data changes; splits and feed lines already written stay.
DO $reverse_guard$
BEGIN
  IF (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc WHERE oid = 'public.split_product_stock(uuid, uuid, integer, text, text, jsonb, text)'::regprocedure)
       IS DISTINCT FROM '42b2f032d4e4c32b57c5e3e58d618e7d'
     OR (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc WHERE oid = 'public.trg_inventory_significant_change()'::regprocedure)
       IS DISTINCT FROM 'b6d714441f87d5d09856443b70b3e65e' THEN
    RAISE EXCEPTION 'REVERSE_GUARD: a function this reverse restores is not the body 20270430120000 installed; a later change would be lost';
  END IF;
END
$reverse_guard$;
CREATE OR REPLACE FUNCTION public.split_product_stock(p_source_product_id uuid, p_target_product_id uuid, p_containers integer,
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

CREATE OR REPLACE FUNCTION public.trg_inventory_significant_change()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $function$
DECLARE v_product_name text; v_qty_change numeric;
BEGIN
  v_qty_change := NEW.quantity_available - COALESCE(OLD.quantity_available, 0);
  IF ABS(v_qty_change) > 10 OR (
    COALESCE(OLD.quantity_available, 0) > 0 AND
    ABS(v_qty_change) > COALESCE(OLD.quantity_available, 1) * 0.10
  ) THEN
    IF auth.uid() IS NOT NULL THEN
      SELECT product_name INTO v_product_name FROM products WHERE id = NEW.product_id;
      INSERT INTO activity_feed (event_type, description, performed_by, related_entity_type, related_entity_id)
      VALUES ('inventory_adjusted',
        COALESCE(v_product_name, 'Product') || ' inventory changed by ' || v_qty_change ||
        ' units (now ' || NEW.quantity_available || ')',
        auth.uid(), 'inventory', NEW.id);
    END IF;
  END IF;
  RETURN NEW;
END; $function$;
