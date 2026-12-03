-- STATUS: NOT APPLIED
-- Rollout: apply the database first and deploy the frontend right after.
-- #2954: Release only the closed history line's live stock link. Its product,
-- quantities, and count stay. Keep the original grants on replaced functions.

SET LOCAL lock_timeout = '10s';
-- Same order as retire_inventory_item (inventory, then count lines) so a live retirement cannot deadlock the apply.
LOCK TABLE public.inventory IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE public.cycle_count_items IN ACCESS EXCLUSIVE MODE;

DO $preflight$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.cycle_count_items'::regclass
       AND confrelid = 'public.inventory'::regclass
       AND conname = 'cycle_count_items_inventory_id_fkey'
       AND contype = 'f'
       AND confdeltype = 'a'
  ) THEN
    RAISE EXCEPTION 'PREFLIGHT_CYCLE_COUNT_INVENTORY_FK: expected cycle_count_items_inventory_id_fkey with ON DELETE NO ACTION';
  END IF;
END;
$preflight$;

-- The original ID identifies retired adjustments without changing old count
-- lines that had no stock row and never adjusted inventory.
ALTER TABLE public.cycle_count_items ADD COLUMN retired_inventory_id uuid;

CREATE OR REPLACE FUNCTION public._retire_inventory_item_replay_impl_20261015(p_inventory_id uuid, p_performed_by uuid DEFAULT NULL::uuid, p_idempotency_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor             uuid;
  v_inv               record;
  v_existing          jsonb;
  v_active_holds      int;
  v_pending_deliv     int;
  v_old_quantity      numeric;
  v_result            jsonb;
BEGIN
  v_actor := auth.uid();
  IF v_actor IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF p_performed_by IS NOT NULL AND p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'p_performed_by does not match authenticated user';
  END IF;
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'Admin access required to retire an inventory item';
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    v_existing := check_idempotency(p_idempotency_key, 'retire_inventory_item');
    IF v_existing IS NOT NULL THEN RETURN v_existing; END IF;
  END IF;

  BEGIN
    SELECT * INTO v_inv FROM inventory WHERE id = p_inventory_id FOR UPDATE NOWAIT;
  EXCEPTION WHEN lock_not_available THEN
    RAISE EXCEPTION 'Cannot delete right now: this stock is being changed by someone else. Try again in a moment.';
  END;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Inventory row not found: %', p_inventory_id;
  END IF;

  -- KI-141: on order is set by _recompute_po_on_order_for_products under advisory lock 73492009 (receiving
  -- also lowers it, under this row's lock). A recompute part-way through could lose its update to this delete,
  -- so take that lock too; only TRY it, because waiting while holding the row lock can deadlock with a
  -- recompute that waits for the row. Holding both, v_inv's on order is current and no recompute can start.
  IF NOT pg_try_advisory_xact_lock(73492009) THEN
    RAISE EXCEPTION 'Cannot delete right now: a purchase order is being saved. Try again in a moment.';
  END IF;
  IF COALESCE(v_inv.quantity_on_order, 0) > 0 THEN
    RAISE EXCEPTION 'Cannot delete: % unit(s) are still on order on an open purchase order. Receive or cancel them first.',
      v_inv.quantity_on_order;
  END IF;

  v_old_quantity := COALESCE(v_inv.quantity_available, 0);

  SELECT COUNT(*) INTO v_active_holds
  FROM inventory_holds
  WHERE product_id = v_inv.product_id AND is_active = true;
  IF v_active_holds > 0 THEN
    RAISE EXCEPTION 'Cannot delete: % active inventory hold(s) on this product. Release holds first.', v_active_holds;
  END IF;

  IF COALESCE(v_inv.quantity_prebooked, 0) > 0 THEN
    RAISE EXCEPTION 'Cannot delete: % unit(s) committed (prebooked) on this product. Cancel/complete the linked orders first.',
      v_inv.quantity_prebooked;
  END IF;

  SELECT COUNT(*) INTO v_pending_deliv
  FROM delivery_items di
  JOIN deliveries d ON d.id = di.delivery_id
  WHERE di.product_id = v_inv.product_id
    AND d.status IN ('scheduled', 'in_progress');
  IF v_pending_deliv > 0 THEN
    RAISE EXCEPTION 'Cannot delete: % delivery(ies) still scheduled/in_progress for this product.', v_pending_deliv;
  END IF;

  -- A count line cannot claim this stock row while we hold its lock.
  -- Refuse before the FK action would have to lock an open count's line.
  IF EXISTS (
    SELECT 1 FROM public.cycle_count_items i
    JOIN public.cycle_counts c ON c.id = i.cycle_count_id
    WHERE i.inventory_id = p_inventory_id AND c.status = 'in_progress'
  ) THEN
    RAISE EXCEPTION 'This stock row is on an open cycle count. Finish or cancel the count before retiring it.';
  END IF;

  INSERT INTO inventory_transactions (
    product_id, transaction_type, quantity, to_location,
    performed_by, notes
  ) VALUES (
    v_inv.product_id, 'adjusted', -v_old_quantity,
    COALESCE(v_inv.location, 'Main Warehouse'),
    v_actor,
    'Inventory record retired (had ' || v_old_quantity || ' available)'
  );

  DELETE FROM inventory WHERE id = p_inventory_id;

  v_result := jsonb_build_object(
    'success', true,
    'inventory_id', p_inventory_id,
    'product_id', v_inv.product_id,
    'retired_quantity', v_old_quantity
  );

  IF p_idempotency_key IS NOT NULL THEN
    PERFORM save_idempotency(p_idempotency_key, 'retire_inventory_item', v_result);
  END IF;

  RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.bump_cycle_count_item_revision()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_cycle_count_id uuid;
  v_status text;
BEGIN
  -- A move has two authoritative parents. Updating only the destination's
  -- revision lets completion of the source count race past the removal. Keep
  -- parent identity immutable; callers must delete then insert, which advances
  -- both parent revisions through this same serialized trigger.
  IF TG_OP = 'UPDATE'
     AND NEW.cycle_count_id IS DISTINCT FROM OLD.cycle_count_id THEN
    RAISE EXCEPTION 'CYCLE_COUNT_ITEM_REPARENT_FORBIDDEN';
  END IF;

  -- The FK updates just this link after deleting its stock row. Keep every
  -- count figure and the closed count's revision intact.
  IF TG_OP = 'UPDATE' AND OLD.inventory_id IS NOT NULL AND NEW.inventory_id IS NULL
     AND (to_jsonb(NEW) - 'inventory_id') = (to_jsonb(OLD) - 'inventory_id')
     AND NOT EXISTS (SELECT 1 FROM public.inventory WHERE id = OLD.inventory_id) THEN
    BEGIN
      SELECT status INTO v_status FROM public.cycle_counts
       WHERE id = OLD.cycle_count_id FOR UPDATE NOWAIT;
    EXCEPTION WHEN lock_not_available THEN
      RAISE EXCEPTION 'Cannot retire right now. This cycle count is being changed. Try again in a moment.';
    END;
    IF v_status IN ('completed', 'cancelled') THEN
      NEW.retired_inventory_id := OLD.inventory_id;
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'This stock row is on an open cycle count. Finish or cancel the count before retiring it.';
  END IF;

  v_cycle_count_id := COALESCE(NEW.cycle_count_id, OLD.cycle_count_id);

  -- BEFORE timing is load-bearing for INSERT: it makes the not-yet-visible
  -- item and completion contend on the same parent row before either can
  -- commit an authoritative decision.
  SELECT cc.status
    INTO v_status
    FROM public.cycle_counts cc
   WHERE cc.id = v_cycle_count_id
   FOR UPDATE;
  IF NOT FOUND THEN
    -- A parent DELETE can cascade after the parent row is no longer visible to
    -- this child trigger. The cascade itself is authoritative; standalone
    -- child writes still require a live parent below.
    IF TG_OP = 'DELETE' THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'CYCLE_COUNT_NOT_FOUND';
  END IF;
  IF v_status IS DISTINCT FROM 'in_progress' THEN
    RAISE EXCEPTION 'CYCLE_COUNT_NOT_IN_PROGRESS';
  END IF;

  UPDATE public.cycle_counts
     SET item_revision = item_revision + 1
   WHERE id = v_cycle_count_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'CYCLE_COUNT_NOT_FOUND'; END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public._reverse_completed_cycle_count_replay_impl_20261015(
  p_cycle_count_id uuid,
  p_reversed_by uuid DEFAULT NULL,
  p_idempotency_key text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_existing jsonb;
  v_status text;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF p_reversed_by IS NOT NULL AND p_reversed_by IS DISTINCT FROM v_actor THEN RAISE EXCEPTION 'ACTOR_MISMATCH'; END IF;
  IF NOT public.is_admin() THEN RAISE EXCEPTION 'ADMIN_REQUIRED'; END IF;
  IF p_idempotency_key IS NOT NULL THEN
    v_existing := public.check_idempotency(p_idempotency_key, 'reverse_completed_cycle_count');
    IF v_existing IS NOT NULL THEN RETURN; END IF;
  END IF;
  SELECT status INTO v_status FROM public.cycle_counts WHERE id = p_cycle_count_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CYCLE_COUNT_NOT_FOUND'; END IF;
  PERFORM 1
  FROM public.inventory i
  JOIN public.cycle_count_items cci ON cci.inventory_id = i.id
  WHERE cci.cycle_count_id = p_cycle_count_id
  ORDER BY i.id
  FOR UPDATE OF i;
  -- A detached line can no longer have its applied adjustment reversed.
  -- Stop the entire reversal before it would change the surviving stock rows.
  IF v_status = 'completed' AND EXISTS (
    SELECT 1 FROM public.cycle_count_items
     WHERE cycle_count_id = p_cycle_count_id AND retired_inventory_id IS NOT NULL
       AND is_counted AND variance <> 0
  ) THEN
    RAISE EXCEPTION 'This count includes an adjustment whose stock row is gone. The count cannot be reversed.';
  END IF;
  PERFORM public._reverse_completed_cycle_count_impl(p_cycle_count_id, v_actor, p_idempotency_key);
END;
$function$;

ALTER TABLE public.cycle_count_items
  DROP CONSTRAINT cycle_count_items_inventory_id_fkey,
  ADD CONSTRAINT cycle_count_items_inventory_id_fkey
    FOREIGN KEY (inventory_id) REFERENCES public.inventory(id) ON DELETE SET NULL;
