-- idempotency-body-check: exempt
-- Why exempt: unchanged from 20270416060000_product_stock_split.sql. split_product_stock replays from
-- product_stock_splits.idempotency_key (UNIQUE, append-only) rather than check_idempotency, because the shared cache expires
-- and an expired key could repeat a stock move; it still saves its receipt with save_idempotency last, in the same
-- transaction. The key is required, checked under advisory locks before any write, and recorded with the move.
--
-- Split stock: fewer lock collisions with other stock writers, and one feed line for a large split
-- (known issues 2026-12-02 split-stock-lock-order-retry and 2026-12-10 split-stock-feed-double-line; plan:
-- docs/plans/2026-12-21-split-stock-lock-order-and-feed-CONTRACT.md).
--
-- WHAT CHANGES, in split_product_stock only (same signature, grants and owner):
--   1. After its idempotency locks and its lock on the products' parents it takes the PO/stock advisory lock 73492009 that PO
--      receiving, field loads, job completion, application-record reversal and the shared stock-row locker already take BEFORE
--      touching stock rows. Those paths and a split now queue behind each other instead of locking the same two rows in different
--      orders. (The parent lock comes first so a split waiting on a brand edit does not hold the global lock while it waits.)
--   2. Before any row lock or the global stock lock it refuses a split while a stock count that includes either product is open. A count being
--      completed is still open until it commits, so a split that meets one now gets the existing STOCK_SPLIT_COUNT_OPEN
--      refusal instead of a deadlock. The same check after the locks (inside the preview) is unchanged.
--   2b. Each of its lock waits (parents, global lock, products, stock rows, profile) gives up after 5 seconds with a named, retryable
--      STOCK_SPLIT_BUSY (SQLSTATE 55P03), because the split holds the global lock while it waits and must not queue receiving,
--      field loads and job completion behind some other long stock change. The setting is restored right after.
--   3. Its two ledger rows and its split record are written before the two stock updates (nothing reads stock from them and
--      neither table has an insert trigger that does), so the large-change feed rule below can check the split record the
--      markers name and so tell the split's own two updates apart. The reconciliation check after the updates, the preview-hash check, replay and idempotency receipt are unchanged.
-- WHAT DOES NOT CHANGE: the order the split locks the stock rows (it still creates a missing target row first, then locks both
--   by product id, which also keeps it clear of tote fill that creates missing rows first), who may split, the refusals.
--
-- trg_inventory_significant_change is re-emitted from its LIVE body (SECURITY DEFINER, search_path public/pg_temp, no feed line
-- without a signed-in user) with one addition: split_product_stock names the split record it just wrote in two transaction-local
-- markers (one per side) just before its two stock updates, and a large change is skipped here only when a marker names a
-- product_stock_splits row for that product whose recorded balances are exactly this update's old and new balance (source goes
-- from source_before to source_after, target from target_before to target_after); the marker is cleared when used, so a later
-- change in the same transaction is still logged, and it works inside a savepoint. Only split_product_stock writes that table;
-- the split writes its own feed line (20270423200000_split_stock_activity_feed.sql). Every other large change is logged as before. The trigger function also gets
-- its EXECUTE revoked from everyone (a trigger needs none), like the sibling feed trigger.
--
-- The migration refuses to run when either live body is not the one this was written against (drift guard).
-- No table, column or policy changes. ROLLBACK: scripts/smoke/product-stock-split-lock-order-reverse.sql restores both
-- bodies exactly (the preflight above accepts them again).

SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE split_stock_lock_order_tx ON COMMIT DROP AS
SELECT pg_current_xact_id()::text AS transaction_id;

DO $tx$
BEGIN
  -- Under autocommit the ON COMMIT DROP marker is already gone here: refuse before any change.
  IF to_regclass('pg_temp.split_stock_lock_order_tx') IS NULL THEN
    RAISE EXCEPTION 'SPLIT_STOCK_LOCK_ORDER_NOT_IN_TRANSACTION: apply this file as one transaction';
  END IF;
  IF (SELECT transaction_id FROM pg_temp.split_stock_lock_order_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'SPLIT_STOCK_LOCK_ORDER_NOT_IN_TRANSACTION: apply this file as one transaction';
  END IF;
END
$tx$;

DO $preflight$
BEGIN
  IF (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc WHERE oid = 'public.split_product_stock(uuid, uuid, integer, text, text, jsonb, text)'::regprocedure)
       IS DISTINCT FROM 'a6c8232776b3335772969b49b4de938d' THEN
    RAISE EXCEPTION 'MIGRATION_PREFLIGHT: split_product_stock is not the body this migration replaces';
  END IF;
  IF (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc WHERE oid = 'public.trg_inventory_significant_change()'::regprocedure)
       IS DISTINCT FROM '665ca8d7ca73f458de8da7649c384d0b' THEN
    RAISE EXCEPTION 'MIGRATION_PREFLIGHT: trg_inventory_significant_change is not the body this migration replaces';
  END IF;
END
$preflight$;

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
  v_prior_timeout text;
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
  -- A count that includes either size and is still open (a completion in progress counts: it commits last) refuses the split
  -- here, before the parents, global or row locks, instead of the two meeting on the stock rows. The preview repeats this under the locks.
  IF EXISTS (SELECT 1 FROM public.cycle_count_items i JOIN public.cycle_counts c ON c.id = i.cycle_count_id
              WHERE c.status = 'in_progress' AND i.product_id IN (p_source_product_id, p_target_product_id)) THEN
    RAISE EXCEPTION 'STOCK_SPLIT_COUNT_OPEN: finish or cancel the stock count that includes these products first';
  END IF;
  -- The locks, each wait limited to 5 seconds: the split holds the global PO/stock lock while it waits for the
  -- products and stock rows, so a split stuck behind some other long stock change must give way (named, retryable refusal)
  -- instead of queueing every receipt, load and job completion behind it. Deadlocks are still detected by PostgreSQL as before.
  v_prior_timeout := current_setting('lock_timeout');
  PERFORM set_config('lock_timeout', '5s', true);
  BEGIN
    -- Parents first (as before): a brand edit that holds one must not make this wait while holding the global lock below.
    PERFORM 1 FROM public.product_parents
     WHERE id IN (SELECT parent_id FROM public.product_parent_members
                   WHERE product_id IN (p_source_product_id, p_target_product_id))
     ORDER BY id FOR UPDATE;
    -- The PO/stock lock PO receiving, field loads, job completion and the shared stock-row locker take before any stock row
    -- (after the key locks, as receive_po_items does), so those paths and a split run one after the other instead of locking
    -- the same two rows in different orders.
    PERFORM pg_advisory_xact_lock(73492009);
    -- Products, then stock rows (parents were locked above): the tote fill and move_product_size order. Holds and orders
    -- lock the same Main Warehouse stock rows.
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
  EXCEPTION WHEN lock_not_available THEN
    RAISE EXCEPTION 'STOCK_SPLIT_BUSY: another stock change is in progress; try again in a moment' USING ERRCODE = '55P03';
  END;
  PERFORM set_config('lock_timeout', v_prior_timeout, true);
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

  -- The ledger rows and the split record come BEFORE the two stock updates, so the large-change feed rule
  -- (trg_inventory_significant_change) can check the split record the markers below name and leave its two updates to the
  -- split's own feed line.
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
  -- One use each: the large-change feed rule (trg_inventory_significant_change) skips the update that matches this split
  -- record's recorded balances and clears the marker, so only these two updates are skipped, even in a savepoint.
  PERFORM set_config('crx.split_feed_skip_src', v_row.id::text, true);
  PERFORM set_config('crx.split_feed_skip_tgt', v_row.id::text, true);
  UPDATE public.inventory SET quantity_available = quantity_available - v_qty, updated_at = now()
   WHERE product_id = p_source_product_id AND location = 'Main Warehouse';
  UPDATE public.inventory SET quantity_available = quantity_available + v_qty, updated_at = now()
   WHERE product_id = p_target_product_id AND location = 'Main Warehouse';
  PERFORM set_config('crx.split_feed_skip_src', '', true);
  PERFORM set_config('crx.split_feed_skip_tgt', '', true);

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

-- The live body, plus the split skip inside the existing large-change branch.
CREATE OR REPLACE FUNCTION public.trg_inventory_significant_change()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $function$
DECLARE v_product_name text; v_qty_change numeric; v_skip text;
BEGIN
  v_qty_change := NEW.quantity_available - COALESCE(OLD.quantity_available, 0);
  IF ABS(v_qty_change) > 10 OR (
    COALESCE(OLD.quantity_available, 0) > 0 AND
    ABS(v_qty_change) > COALESCE(OLD.quantity_available, 1) * 0.10
  ) THEN
    -- One of the two stock updates split_product_stock makes: it names the split record it just wrote in a transaction-local
    -- marker (one per side, cleared when used), and that record (only that function writes the table) must name this product and
    -- record exactly this old and new balance. The split writes its own feed line, so the generic line is skipped for these
    -- two updates only; a later change in the same transaction, even with the same balances, finds the marker cleared.
    IF NEW.location = 'Main Warehouse' THEN
      v_skip := NULLIF(current_setting('crx.split_feed_skip_src', true), '');
      IF v_skip IS NOT NULL AND EXISTS (
        SELECT 1 FROM public.product_stock_splits s
         WHERE s.id::text = v_skip AND s.source_product_id = NEW.product_id
           AND OLD.quantity_available = s.source_before AND NEW.quantity_available = s.source_after
      ) THEN
        PERFORM set_config('crx.split_feed_skip_src', '', true);
        RETURN NEW;
      END IF;
      v_skip := NULLIF(current_setting('crx.split_feed_skip_tgt', true), '');
      IF v_skip IS NOT NULL AND EXISTS (
        SELECT 1 FROM public.product_stock_splits s
         WHERE s.id::text = v_skip AND s.target_product_id = NEW.product_id
           AND OLD.quantity_available = s.target_before AND NEW.quantity_available = s.target_after
      ) THEN
        PERFORM set_config('crx.split_feed_skip_tgt', '', true);
        RETURN NEW;
      END IF;
    END IF;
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
ALTER FUNCTION public.trg_inventory_significant_change() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.trg_inventory_significant_change() FROM PUBLIC, anon, authenticated, service_role, metabase_ro;
