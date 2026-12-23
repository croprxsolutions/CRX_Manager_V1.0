-- Rollback for 20270502160000_safe_save_inventory_operations. Run as ONE transaction (psql -1 with ON_ERROR_STOP).
-- Restores the lookup and receipt trigger exactly as 20270502130000 wrote them, and the Add body from 20270417035000;
-- drops _safe_save_id_field. Receipts already stored keep their date. Deletes no rows. The migration's ledger row
-- stays: to go forward again, write a new migration.
-- Refuses once a later migration has changed the list, the lookup, the trigger or the Add body: undo that one first.
-- Take the Inventory safe-save screen back first, and ask people to refresh open tabs: without the id in its reply
-- that screen says "can't tell yet" after every add.
SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE safe_save_inventory_reverse_tx ON COMMIT DROP AS
SELECT pg_current_xact_id()::text AS transaction_id;

DO $pre$
DECLARE
  v_changed text;
BEGIN
  IF to_regclass('pg_temp.safe_save_inventory_reverse_tx') IS NULL THEN
    RAISE EXCEPTION 'SAFE_SAVE_INVENTORY_REVERSE: run this file as one transaction (psql -1)';
  END IF;
  IF (SELECT transaction_id FROM pg_temp.safe_save_inventory_reverse_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'SAFE_SAVE_INVENTORY_REVERSE: run this file as one transaction (psql -1)';
  END IF;
  IF to_regprocedure('public._safe_save_id_field(text)') IS NULL THEN
    RAISE EXCEPTION 'SAFE_SAVE_INVENTORY_REVERSE: not applied, or already rolled back';
  END IF;
  SELECT string_agg(pin.name, ', ' ORDER BY pin.name) INTO v_changed FROM (VALUES
      ('_safe_save_id_field', '52d9dcbb939a196c0371e7001bcb0ebf'),
      ('get_request_status', '54cb798322c475d6031275a8c2687599'),
      ('_keep_safe_save_receipt_30_days', '3c931c8c743c101cdf6138c71f401035'),
      ('_manual_inventory_add_replay_impl_20261015', 'de4a45633b02e2d1c4d2c1e337abe7aa')
    ) AS pin(name, body)
    WHERE (SELECT array_agg(md5(replace(p.prosrc, chr(13), ''))) FROM pg_proc p
            WHERE p.pronamespace = 'public'::regnamespace AND p.proname = pin.name)
          IS DISTINCT FROM ARRAY[pin.body];
  IF v_changed IS NOT NULL THEN
    RAISE EXCEPTION 'SAFE_SAVE_INVENTORY_REVERSE: a later migration changed %; undo that one first', v_changed;
  END IF;
  IF (SELECT pg_get_triggerdef(oid) FROM pg_trigger WHERE tgrelid = 'public.idempotency_keys'::regclass
        AND tgname = 'keep_safe_save_receipt_30_days')
     IS DISTINCT FROM 'CREATE TRIGGER keep_safe_save_receipt_30_days BEFORE INSERT ON public.idempotency_keys '
       || 'FOR EACH ROW WHEN ((_safe_save_id_field(new.operation) IS NOT NULL)) EXECUTE FUNCTION _keep_safe_save_receipt_30_days()' THEN
    RAISE EXCEPTION 'SAFE_SAVE_INVENTORY_REVERSE: a later migration changed the trigger; undo that one first';
  END IF;
END
$pre$;

CREATE OR REPLACE TRIGGER keep_safe_save_receipt_30_days
  BEFORE INSERT ON public.idempotency_keys
  FOR EACH ROW
  WHEN (NEW.operation IN ('save_blend_recipe', 'create_delivery_with_items'))
  EXECUTE FUNCTION public._keep_safe_save_receipt_30_days();

COMMENT ON FUNCTION public._keep_safe_save_receipt_30_days() IS
  'Keeps the receipts of the operations named in its trigger for 30 days. Before adding an operation, check '
  'that its keys are random per request and that nothing else reads its receipts with a shorter memory.';

CREATE OR REPLACE FUNCTION public.get_request_status(p_request_key text)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_uuid constant text := '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
  v_operation text;
  v_receipt record;
  v_record_id text;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = v_actor AND is_active = true
                   AND role IN ('admin', 'sales_rep', 'driver', 'applicator', 'office')) THEN
    RAISE EXCEPTION 'NOT_AUTHORIZED: only an active staff account can check a request' USING ERRCODE = '42501';
  END IF;
  -- Only a key this person's own screen made, for a save whose receipt always names the person and the record:
  -- <operation>:<their id>:<random id>. Another save needs its receipts checked before it is added here.
  IF p_request_key IS NULL OR p_request_key !~
       ('^(save_blend_recipe|create_delivery_with_items):' || v_actor::text || ':' || v_uuid || '$') THEN
    RAISE EXCEPTION 'REQUEST_KEY_NOT_OWNED: only your own recipe or delivery save can be checked' USING ERRCODE = '22023';
  END IF;
  v_operation := split_part(p_request_key, ':', 1);

  -- A running save holds this lock until it commits or rolls back. Shared and without waiting, so a lookup
  -- never queues behind a save and two lookups never block each other.
  IF NOT pg_try_advisory_xact_lock_shared(hashtextextended('crx:idempotency:' || p_request_key, 0)) THEN
    RETURN jsonb_build_object('state', 'in_progress');
  END IF;

  SELECT k.operation, k.result, k.request_actor_id INTO v_receipt
    FROM public.idempotency_keys k WHERE k.idempotency_key = p_request_key;
  -- An expired receipt that is still stored counts too: the save did happen.
  IF FOUND THEN
    v_record_id := v_receipt.result ->> CASE v_operation WHEN 'save_blend_recipe' THEN 'recipe_id' ELSE 'delivery_id' END;
    IF v_receipt.operation = v_operation AND v_receipt.request_actor_id = v_actor AND v_record_id ~ ('^' || v_uuid || '$') THEN
      -- The id only: never names, amounts, quantities or costs.
      RETURN jsonb_build_object('state', 'saved', 'operation', v_operation, 'record_id', v_record_id);
    END IF;
    -- A receipt that does not prove this person's save must never be reported as one.
    RETURN jsonb_build_object('state', 'unclear');
  END IF;

  IF EXISTS (SELECT 1 FROM public.retired_uncertain_requests WHERE request_key = p_request_key) THEN
    RETURN jsonb_build_object('state', 'retired');
  END IF;
  RETURN jsonb_build_object('state', 'not_found');
END;
$function$;

COMMENT ON FUNCTION public.get_request_status(text) IS
  'Read-only: did this signed-in person''s own recipe or delivery save go through? '
  'state = in_progress | saved | unclear | retired | not_found; only saved is proof. '
  'not_found is not proof of failure: the request may still be travelling, or its receipt may have expired and been removed. '
  'retired means nothing can save under the key any more, not that nothing did.';

CREATE OR REPLACE FUNCTION public._manual_inventory_add_replay_impl_20261015(
  p_product_id      uuid,
  p_location        text,
  p_quantity        numeric,
  p_unit_size       text    DEFAULT NULL::text,
  p_performed_by    uuid    DEFAULT NULL::uuid,
  p_notes           text    DEFAULT NULL::text,
  p_unit_cost       numeric DEFAULT NULL::numeric,
  p_idempotency_key text    DEFAULT NULL::text,
  p_reorder_point   numeric DEFAULT NULL::numeric,
  p_min_stock_level numeric DEFAULT NULL::numeric
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor    uuid;
  v_existing record;
  v_product  record;
  v_note     text;
  v_idemp_existing jsonb;
  v_result   jsonb;
BEGIN
  v_actor := auth.uid();
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF p_performed_by IS NOT NULL AND p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM profiles WHERE id = v_actor AND is_active = true AND role = 'admin') THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE: Only active admins can adjust inventory';
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    v_idemp_existing := check_idempotency(p_idempotency_key, 'manual_inventory_add');
    IF v_idemp_existing IS NOT NULL THEN RETURN v_idemp_existing; END IF;
  END IF;

  SELECT * INTO v_existing
  FROM inventory WHERE product_id = p_product_id AND location = COALESCE(p_location, 'Main Warehouse');

  IF FOUND THEN
    RAISE EXCEPTION 'Inventory record already exists for this product at this location. Use Receive or Adjust instead.';
  END IF;

  SELECT * INTO v_product FROM products WHERE id = p_product_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Product not found';
  END IF;
  -- Whole-item products take whole quantities (20270314100000; D4: refuse, never round).
  PERFORM public._assert_whole_item_quantity(p_product_id, p_quantity);

  INSERT INTO inventory (product_id, location, quantity_available, unit_size, reorder_point, min_stock_level)
  VALUES (
    p_product_id,
    COALESCE(p_location, 'Main Warehouse'),
    GREATEST(p_quantity, 0),
    COALESCE(p_unit_size, v_product.unit_size),
    GREATEST(COALESCE(p_reorder_point, 0), 0),
    GREATEST(COALESCE(p_min_stock_level, 0), 0)
  );

  -- p_unit_cost is ignored: inventory notes are readable by sales reps, and cost is admin-only.
  v_note := COALESCE(p_notes, 'Initial inventory record created with ' || p_quantity || ' units');

  IF p_quantity > 0 THEN
    INSERT INTO inventory_transactions (
      product_id, transaction_type, quantity,
      to_location, performed_by, notes
    ) VALUES (
      p_product_id, 'adjusted', p_quantity,
      COALESCE(p_location, 'Main Warehouse'), v_actor,
      v_note
    );
  END IF;

  v_result := jsonb_build_object('success', true);

  IF p_idempotency_key IS NOT NULL THEN
    PERFORM save_idempotency(p_idempotency_key, 'manual_inventory_add', v_result);
  END IF;

  RETURN v_result;
END;
$function$;

DROP FUNCTION public._safe_save_id_field(text);

DO $post$
DECLARE
  v_wrong text;
BEGIN
  SELECT string_agg(pin.name, ', ' ORDER BY pin.name) INTO v_wrong FROM (VALUES
      ('get_request_status', '0d14d8fc2bbf2b6da15c9dc3cb44fdbc'),
      ('_manual_inventory_add_replay_impl_20261015', '84c8fda817beae6d29b034ddbe8b2c75')
    ) AS pin(name, body)
    WHERE (SELECT array_agg(md5(replace(p.prosrc, chr(13), ''))) FROM pg_proc p
            WHERE p.pronamespace = 'public'::regnamespace AND p.proname = pin.name)
          IS DISTINCT FROM ARRAY[pin.body];
  IF v_wrong IS NOT NULL THEN
    RAISE EXCEPTION 'SAFE_SAVE_INVENTORY_REVERSE: not restored exactly: %', v_wrong;
  END IF;
  SELECT string_agg(want.signature, ', ') INTO v_wrong FROM (VALUES
      ('public.get_request_status(text)', ARRAY['authenticated', 'postgres']),
      ('public._keep_safe_save_receipt_30_days()', ARRAY['postgres']),
      ('public._manual_inventory_add_replay_impl_20261015(uuid,text,numeric,text,uuid,text,numeric,text,numeric,numeric)', ARRAY['postgres'])
    ) AS want(signature, callers)
    WHERE (SELECT ARRAY(SELECT DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END
                          FROM aclexplode(p.proacl) a WHERE a.privilege_type = 'EXECUTE' ORDER BY 1)
             FROM pg_proc p WHERE p.oid = to_regprocedure(want.signature)) IS DISTINCT FROM want.callers;
  IF v_wrong IS NOT NULL THEN
    RAISE EXCEPTION 'SAFE_SAVE_INVENTORY_REVERSE: the wrong people can run: %', v_wrong;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger t WHERE t.tgrelid = 'public.idempotency_keys'::regclass
       AND t.tgname = 'keep_safe_save_receipt_30_days' AND t.tgenabled = 'O'
       AND t.tgfoid = 'public._keep_safe_save_receipt_30_days()'::regprocedure
       AND pg_get_triggerdef(t.oid) LIKE '%WHEN ((new.operation = ANY (ARRAY[''save_blend_recipe''::text, ''create_delivery_with_items''::text])))%'
  ) THEN
    RAISE EXCEPTION 'SAFE_SAVE_INVENTORY_REVERSE: the 30-day receipt trigger is not restored';
  END IF;
END
$post$;
