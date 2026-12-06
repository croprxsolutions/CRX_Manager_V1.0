-- #2954. Keep closed count history when its inventory row is retired.
-- Rollback: restore the original FK action and retire/revision definitions in a
-- new migration. Keep the reversal refusal if any count lines were detached.
-- actor-binding-check: exempt. Both redefined impls are revoked from PUBLIC, anon, authenticated and
-- service_role; their only callers (retire_inventory_item, the reverse replay impl) bind the actor to
-- auth.uid() and raise ACTOR_MISMATCH, and the impls still refuse a mismatch with their legacy message.

SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE retire_counted_stock_attrs ON COMMIT DROP AS
SELECT expected.*, p.oid AS fn_oid, to_jsonb(p) - 'prosrc' AS attrs
  FROM (VALUES
    ('public._retire_inventory_item_replay_impl_20261015(uuid,uuid,text)', 'fc41034894f87724c8060e4d92eb4a6a', '9d37699891002b3dd56c0ca5ad7d9f76'),
    ('public._reverse_completed_cycle_count_impl(uuid,uuid,text)', 'e73e7c0d020fd9645ce19d4d9fe1ca13', '33ad4a4dc45a79716561f76091f4f07a'),
    ('public.bump_cycle_count_item_revision()', '23695c9c6564add7a4962341d335566e', '5b05e82b1308e665374e595e28513847')
  ) AS expected(signature, old_md5, new_md5)
  LEFT JOIN pg_proc p ON p.oid = to_regprocedure(expected.signature);

DO $preflight$
BEGIN
  IF to_regclass('pg_temp.retire_counted_stock_attrs') IS NULL THEN
    RAISE EXCEPTION 'PREFLIGHT_FAIL: run this file as one transaction';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_temp.retire_counted_stock_attrs a
    LEFT JOIN pg_proc p ON p.oid = a.fn_oid
    WHERE md5(replace(p.prosrc, chr(13), '')) IS DISTINCT FROM a.old_md5
       OR NOT p.prosecdef OR p.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp']
       OR has_function_privilege('anon', p.oid, 'EXECUTE')
       OR has_function_privilege('authenticated', p.oid, 'EXECUTE')
       OR has_function_privilege('service_role', p.oid, 'EXECUTE')
       OR (SELECT count(*) FROM pg_proc sibling
           WHERE sibling.pronamespace = p.pronamespace AND sibling.proname = p.proname) <> 1
  ) THEN
    RAISE EXCEPTION 'PREFLIGHT_FAIL: stock retire or cycle count function body, permissions or overload drift';
  END IF;
  -- The new reversal refusal reads an unlinked counted line with a variance as a retired stock row.
  -- None may exist before this change (live had 0 on 2026-12-04), so every later one comes from a retirement.
  IF EXISTS (
    SELECT 1 FROM public.cycle_count_items cci
    JOIN public.cycle_counts cc ON cc.id = cci.cycle_count_id
    WHERE cc.status = 'completed' AND cci.is_counted AND cci.variance <> 0 AND cci.inventory_id IS NULL
  ) THEN
    RAISE EXCEPTION 'PREFLIGHT_FAIL: a completed count already has an unlinked counted line with a variance';
  END IF;
END;
$preflight$;

DO $stock_fk$
DECLARE
  v_link_column smallint;
  v_stock_id smallint;
  v_fk_count integer;
  v_fk_name text;
  v_expected_fk boolean;
BEGIN
  SELECT attnum INTO v_link_column FROM pg_attribute
   WHERE attrelid = 'public.cycle_count_items'::regclass AND attname = 'inventory_id'
     AND NOT attnotnull AND NOT attisdropped;
  SELECT attnum INTO v_stock_id FROM pg_attribute
   WHERE attrelid = 'public.inventory'::regclass AND attname = 'id' AND NOT attisdropped;

  SELECT count(*), min(conname::text),
         bool_and(confdeltype = 'a' AND confupdtype = 'a' AND confmatchtype = 's'
                  AND NOT condeferrable AND convalidated)
    INTO v_fk_count, v_fk_name, v_expected_fk
    FROM pg_constraint
   WHERE contype = 'f' AND conrelid = 'public.cycle_count_items'::regclass
     AND confrelid = 'public.inventory'::regclass
     AND conkey = ARRAY[v_link_column] AND confkey = ARRAY[v_stock_id];
  IF v_fk_count <> 1 OR v_expected_fk IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'PREFLIGHT_FAIL: expected one validated no-action stock foreign key on a nullable count line';
  END IF;

  EXECUTE format('ALTER TABLE public.cycle_count_items DROP CONSTRAINT %I,
    ADD CONSTRAINT %I FOREIGN KEY (inventory_id) REFERENCES public.inventory(id) ON DELETE SET NULL',
    v_fk_name, v_fk_name);

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = v_fk_name AND contype = 'f' AND conrelid = 'public.cycle_count_items'::regclass
       AND confrelid = 'public.inventory'::regclass AND conkey = ARRAY[v_link_column]
       AND confkey = ARRAY[v_stock_id] AND confdeltype = 'n' AND convalidated
  ) THEN
    RAISE EXCEPTION 'POSTFLIGHT_FAIL: stock foreign key was not replaced';
  END IF;
END;
$stock_fk$;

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

  -- A new count line has to take a conflicting lock on this stock row.
  IF EXISTS (
    SELECT 1 FROM public.cycle_count_items cci
    JOIN public.cycle_counts cc ON cc.id = cci.cycle_count_id
    WHERE cci.inventory_id = p_inventory_id AND cc.status = 'in_progress'
  ) THEN
    RAISE EXCEPTION 'This stock row is on an open cycle count. Finish or cancel the count first.';
  END IF;

  -- Completion can hold a count line while waiting for this stock row.
  BEGIN
    PERFORM 1 FROM public.cycle_count_items cci
     WHERE cci.inventory_id = p_inventory_id
     FOR UPDATE NOWAIT;
  EXCEPTION WHEN lock_not_available THEN
    RAISE EXCEPTION 'A cycle count for this stock row is being changed. Try again in a moment.';
  END;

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

CREATE OR REPLACE FUNCTION public._reverse_completed_cycle_count_impl(
  p_cycle_count_id  uuid,
  p_reversed_by     uuid DEFAULT NULL,
  p_idempotency_key text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_actor    uuid;
  v_count    record;
  v_item     record;
  v_new_qty  numeric;
  v_existing jsonb;
BEGIN
  v_actor := auth.uid();
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;
  IF p_reversed_by IS NOT NULL AND p_reversed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'p_reversed_by does not match authenticated user';
  END IF;
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'Admin access required to reverse a cycle count';
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    v_existing := check_idempotency(p_idempotency_key, 'reverse_completed_cycle_count');
    IF v_existing IS NOT NULL THEN RETURN; END IF;
  END IF;

  SELECT * INTO v_count
    FROM cycle_counts
   WHERE id = p_cycle_count_id
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Cycle count not found';
  END IF;

  IF v_count.status != 'completed' THEN
    RAISE EXCEPTION 'Only completed cycle counts can be reversed (current status: %)', v_count.status;
  END IF;

  -- The caller already holds the count and its surviving stock rows.
  IF EXISTS (
    SELECT 1 FROM public.cycle_count_items cci
    WHERE cci.cycle_count_id = p_cycle_count_id AND cci.is_counted
      AND cci.variance <> 0 AND cci.inventory_id IS NULL
  ) THEN
    RAISE EXCEPTION 'This count cannot be reversed because a stock row it adjusted is no longer available. Review the count and reconcile stock with an inventory adjustment.';
  END IF;

  FOR v_item IN
    SELECT cci.*, i.quantity_available
    FROM cycle_count_items cci
    LEFT JOIN inventory i ON i.id = cci.inventory_id
    WHERE cci.cycle_count_id = p_cycle_count_id
      AND cci.is_counted = true
      AND cci.variance IS NOT NULL
      AND cci.variance <> 0
  LOOP
    IF v_item.inventory_id IS NOT NULL AND v_item.quantity_available IS NOT NULL THEN
      IF COALESCE(v_item.quantity_available, 0) - v_item.variance < 0 THEN
        RAISE EXCEPTION 'Reversing cycle count for product % would set on-hand to % (currently %, would subtract %). Inventory has changed since the count completed; manual reconciliation required before reversing.',
          v_item.product_id,
          COALESCE(v_item.quantity_available, 0) - v_item.variance,
          COALESCE(v_item.quantity_available, 0),
          v_item.variance;
      END IF;

      v_new_qty := COALESCE(v_item.quantity_available, 0) - v_item.variance;

      UPDATE inventory
      SET quantity_available = v_new_qty,
          updated_at         = now()
      WHERE id = v_item.inventory_id;

      INSERT INTO inventory_transactions (
        product_id, transaction_type, quantity,
        to_location, performed_by, notes
      ) VALUES (
        v_item.product_id, 'adjusted', -v_item.variance,
        (SELECT location FROM inventory WHERE id = v_item.inventory_id),
        v_actor,
        'REVERSED cycle count ' || v_count.count_number ||
        ': undid adjustment of ' || v_item.variance ||
        ' (was ' || v_item.expected_qty || ' -> ' || v_item.counted_qty || ')'
      );
    END IF;
  END LOOP;

  UPDATE cycle_counts
  SET status = 'cancelled',
      notes  = COALESCE(notes || E'\n', '') || 'Reversed on ' ||
               to_char(now(), 'YYYY-MM-DD HH24:MI') || ' by user ' || v_actor::text
  WHERE id = p_cycle_count_id;

  IF p_idempotency_key IS NOT NULL THEN
    PERFORM save_idempotency(p_idempotency_key, 'reverse_completed_cycle_count', '{}'::jsonb);
  END IF;
END;
$$;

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

  v_cycle_count_id := COALESCE(NEW.cycle_count_id, OLD.cycle_count_id);

  -- Allow only the foreign-key action on a closed line after its stock row
  -- is gone. Reversal can hold the count header while waiting for stock.
  IF TG_OP = 'UPDATE' AND pg_trigger_depth() > 1
     AND OLD.inventory_id IS NOT NULL AND NEW.inventory_id IS NULL
     AND (to_jsonb(NEW) - 'inventory_id') = (to_jsonb(OLD) - 'inventory_id')
     AND NOT EXISTS (SELECT 1 FROM public.inventory WHERE id = OLD.inventory_id) THEN
    SELECT status INTO v_status FROM public.cycle_counts WHERE id = v_cycle_count_id;
    IF v_status IN ('completed', 'cancelled') THEN RETURN NEW; END IF;
    RAISE EXCEPTION 'This stock row is on an open cycle count. Finish or cancel the count first.';
  END IF;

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

DO $postflight$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_temp.retire_counted_stock_attrs a
    LEFT JOIN pg_proc p ON p.oid = a.fn_oid
    WHERE (to_jsonb(p) - 'prosrc') IS DISTINCT FROM a.attrs
       OR md5(replace(p.prosrc, chr(13), '')) IS DISTINCT FROM a.new_md5
  ) THEN
    RAISE EXCEPTION 'POSTFLIGHT_FAIL: stock retire or cycle count function body or attributes drift';
  END IF;
  RAISE NOTICE 'POSTFLIGHT_OK: stock retirement preserves closed cycle count history';
END;
$postflight$;
