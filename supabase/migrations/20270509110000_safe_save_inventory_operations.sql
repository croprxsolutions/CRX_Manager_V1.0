-- ============================================================================
-- 20270509110000_safe_save_inventory_operations
-- Safe-save rollout, batch P1, database part: the Inventory page can ask "did my save happen?" for adding stock,
-- releasing a hold and deleting an item, and those three saves keep their receipt for 30 days.
-- STATUS: NOT APPLIED. Main restamps at merge time. Must stay after 20270502130000_safe_save_request_status.
-- ============================================================================
-- Contract: docs/plans/2026-12-22-safe-save-inventory-CONTRACT.md.
--
-- WHAT:
--   1. _safe_save_id_field(text): new. The one list of saves the lookup covers, and the reply field that names
--      the saved record. A later batch changes only this function.
--   2. get_request_status: reads that list instead of naming two operations. Its other rules are unchanged.
--   3. keep_safe_save_receipt_30_days: the trigger's condition reads the same list.
--   4. _manual_inventory_add_replay_impl_20261015: the reply also carries the new row's inventory_id.
--
-- WHY THESE THREE MAY JOIN: each writes its receipt in the transaction of the finished work, as its last step,
--   and require_bound_replay_receipt_20261015 refuses to commit a receipt without its person and exact request.
--   The page makes their keys at random. Besides the replay of the save itself, only retire_uncertain_request
--   reads them, as it does every receipt. The preflight checks all of this.
--
-- NOT CHANGED: who may do what, every quantity, refusal, lock and history line, all tables, policies and grants.
--   No rows change. release_inventory_hold and retire_inventory_item already return their id when they do the work.
--   A manual_inventory_add receipt stored before this file has no id: the lookup says "unclear" (none live 2026-12-22).
--
-- APPLY: as ONE transaction (the migration runner, or psql -1 with ON_ERROR_STOP), at a quiet time: replacing the
--   trigger waits up to 5 seconds for running saves, and every new save that writes a receipt, payments included,
--   waits behind it.
-- ROLLBACK: scripts/smoke/safe-save-inventory-operations-reverse.sql (one transaction).
-- ============================================================================

SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE safe_save_inventory_tx ON COMMIT DROP AS
SELECT pg_current_xact_id()::text AS transaction_id;

DO $preflight$
DECLARE
  v_changed text;
BEGIN
  -- Under autocommit the ON COMMIT DROP marker is already gone here: refuse before any change.
  IF to_regclass('pg_temp.safe_save_inventory_tx') IS NULL THEN
    RAISE EXCEPTION 'SAFE_SAVE_INVENTORY_NOT_IN_TRANSACTION: apply this file as one transaction';
  END IF;
  IF (SELECT transaction_id FROM pg_temp.safe_save_inventory_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'SAFE_SAVE_INVENTORY_NOT_IN_TRANSACTION: apply this file as one transaction';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = '_safe_save_id_field') THEN
    RAISE EXCEPTION 'SAFE_SAVE_INVENTORY_PREFLIGHT: already applied, or a name is taken';
  END IF;
  -- The bodies this file replaces or relies on: the trial's two (20270502130000), and the rest as read live 2026-12-22.
  SELECT string_agg(pin.name, ', ' ORDER BY pin.name) INTO v_changed FROM (VALUES
      ('get_request_status', '0d14d8fc2bbf2b6da15c9dc3cb44fdbc'),
      ('_keep_safe_save_receipt_30_days', '3c931c8c743c101cdf6138c71f401035'),
      ('manual_inventory_add', '7707048849ae1fd83486a0cd4e27bb92'),
      ('_manual_inventory_add_replay_impl_20261015', '84c8fda817beae6d29b034ddbe8b2c75'),
      ('release_inventory_hold', 'aa1ae582d66c119c348612a3b0e4f612'),
      ('_release_inventory_hold_replay_impl_20261015', '7ba73d49affa67b73c6eff7a9fcc421a'),
      ('retire_inventory_item', '563afb40675f3415f9650221eda1590f'),
      ('_retire_inventory_item_replay_impl_20261015', '9d37699891002b3dd56c0ca5ad7d9f76'),
      ('check_idempotency_intent', 'edc73be809069669e8441eba7acf443d'),
      ('_bind_replay_receipt_20261015', '722ddd3b5d9174c598735cb321088f73'),
      ('save_idempotency', 'f600171c426e48c995f204c4dac3ff8b'),
      ('check_idempotency', 'cb810b6f78d587b8e0f2869f87ded757'),
      ('_guard_idempotency_key_insert', 'b6d31e7221291e5fb9c40aa146c93ef6'),
      ('_require_bound_replay_receipt_20261015', '5c0478525131ddbeb7b96ef1535ff91e'),
      ('retire_uncertain_request', 'd12deff0ffc160cc6d845afc22ffa41d'),
      ('_replay_fingerprint_20261015', '68d5c0c62579349ced47c89e6b65ccaf'),
      ('_assert_whole_item_quantity', 'cd6bbb13b43f4c8db6aaf65fd3802898'),
      ('is_admin', 'f76bf61116c3bd52bd9c6ea125079b73')
    ) AS pin(name, body)
    WHERE (SELECT array_agg(md5(replace(p.prosrc, chr(13), ''))) FROM pg_proc p
            WHERE p.pronamespace = 'public'::regnamespace AND p.proname = pin.name)
          IS DISTINCT FROM ARRAY[pin.body];
  IF v_changed IS NOT NULL THEN
    RAISE EXCEPTION 'SAFE_SAVE_INVENTORY_PREFLIGHT: changed since this was written, re-check: %', v_changed;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger t WHERE t.tgrelid = 'public.idempotency_keys'::regclass
       AND t.tgname = 'keep_safe_save_receipt_30_days' AND t.tgenabled = 'O'
       AND t.tgfoid = 'public._keep_safe_save_receipt_30_days()'::regprocedure
       AND pg_get_triggerdef(t.oid) LIKE '%WHEN ((new.operation = ANY (ARRAY[''save_blend_recipe''::text, ''create_delivery_with_items''::text])))%'
  ) THEN
    RAISE EXCEPTION 'SAFE_SAVE_INVENTORY_PREFLIGHT: the 30-day receipt trigger is not the one from 20270502130000';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger t WHERE t.tgrelid = 'public.idempotency_keys'::regclass
       AND t.tgname = 'guard_idempotency_key_insert' AND t.tgenabled = 'O'
       AND t.tgfoid = 'public._guard_idempotency_key_insert()'::regprocedure
       AND pg_get_triggerdef(t.oid) = 'CREATE TRIGGER guard_idempotency_key_insert BEFORE INSERT ON public.idempotency_keys '
         || 'FOR EACH ROW EXECUTE FUNCTION _guard_idempotency_key_insert()'
  ) THEN
    RAISE EXCEPTION 'SAFE_SAVE_INVENTORY_PREFLIGHT: the check on new receipts is missing, off or changed';
  END IF;
  -- Later migrations rebuild this trigger's list, so check it still covers the three.
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger t WHERE t.tgrelid = 'public.idempotency_keys'::regclass
       AND t.tgname = 'require_bound_replay_receipt_20261015' AND t.tgenabled = 'O'
       AND t.tgfoid = 'public._require_bound_replay_receipt_20261015()'::regprocedure
       AND pg_get_triggerdef(t.oid) LIKE '%AFTER INSERT OR UPDATE ON public.idempotency_keys %'
       AND pg_get_triggerdef(t.oid) LIKE '%''manual_inventory_add''::text%'
       AND pg_get_triggerdef(t.oid) LIKE '%''release_inventory_hold''::text%'
       AND pg_get_triggerdef(t.oid) LIKE '%''retire_inventory_item''::text%'
  ) THEN
    RAISE EXCEPTION 'SAFE_SAVE_INVENTORY_PREFLIGHT: these saves may now store a receipt that names no person or request';
  END IF;
END
$preflight$;

CREATE FUNCTION public._safe_save_id_field(p_operation text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $function$
  SELECT CASE p_operation
    WHEN 'save_blend_recipe' THEN 'recipe_id'
    WHEN 'create_delivery_with_items' THEN 'delivery_id'
    WHEN 'manual_inventory_add' THEN 'inventory_id'
    WHEN 'release_inventory_hold' THEN 'hold_id'
    WHEN 'retire_inventory_item' THEN 'inventory_id'
  END
$function$;

COMMENT ON FUNCTION public._safe_save_id_field(text) IS
  'The saves get_request_status answers for and whose receipts last 30 days, with the reply field that names the '
  'saved record; null for every other save. Before adding one, check that its receipt is written with the finished '
  'work, names the person and the exact request, that its keys are random per request, and that nothing else reads '
  'its receipts with a shorter memory. Every receipt insert, payments included, runs this, so it must never raise.';

-- service_role may insert a receipt directly, and a trigger condition runs as whoever inserts.
REVOKE ALL ON FUNCTION public._safe_save_id_field(text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public._safe_save_id_field(text) TO service_role;

-- VOLATILE on purpose: the receipt read must take a fresh snapshot after the lock attempt. A STABLE function
-- would read with the caller's older snapshot and could miss a save that committed just before.
-- idempotency-body-check: exempt — this function only reads; it takes the request key to look it up.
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
  v_id_field text;
  v_receipt record;
  v_record_id text;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = v_actor AND is_active = true
                   AND role IN ('admin', 'sales_rep', 'driver', 'applicator', 'office')) THEN
    RAISE EXCEPTION 'NOT_AUTHORIZED: only an active staff account can check a request' USING ERRCODE = '42501';
  END IF;
  -- Only a key this person's own screen made, <operation>:<their id>:<random id>, for a save on the list in
  -- _safe_save_id_field: one whose receipt always names the person and the record.
  v_operation := split_part(p_request_key, ':', 1);
  v_id_field := public._safe_save_id_field(v_operation);
  IF p_request_key IS NULL OR v_id_field IS NULL
     OR p_request_key !~ ('^[a-z_]+:' || v_actor::text || ':' || v_uuid || '$') THEN
    RAISE EXCEPTION 'REQUEST_KEY_NOT_OWNED: only your own save, of a kind this check covers, can be checked' USING ERRCODE = '22023';
  END IF;

  -- A running save holds this lock until it commits or rolls back. Shared and without waiting, so a lookup
  -- never queues behind a save and two lookups never block each other.
  IF NOT pg_try_advisory_xact_lock_shared(hashtextextended('crx:idempotency:' || p_request_key, 0)) THEN
    RETURN jsonb_build_object('state', 'in_progress');
  END IF;

  SELECT k.operation, k.result, k.request_actor_id INTO v_receipt
    FROM public.idempotency_keys k WHERE k.idempotency_key = p_request_key;
  -- An expired receipt that is still stored counts too: the save did happen.
  IF FOUND THEN
    v_record_id := v_receipt.result ->> v_id_field;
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
  'Read-only: did this signed-in person''s own save go through? Covers the saves listed in _safe_save_id_field. '
  'state = in_progress | saved | unclear | retired | not_found; only saved is proof. '
  'not_found is not proof of failure: the request may still be travelling, or its receipt may have expired and been removed. '
  'retired means nothing can save under the key any more, not that nothing did.';

REVOKE ALL ON FUNCTION public.get_request_status(text) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.get_request_status(text) TO authenticated;

CREATE OR REPLACE TRIGGER keep_safe_save_receipt_30_days
  BEFORE INSERT ON public.idempotency_keys
  FOR EACH ROW
  WHEN (public._safe_save_id_field(NEW.operation) IS NOT NULL)
  EXECUTE FUNCTION public._keep_safe_save_receipt_30_days();

COMMENT ON FUNCTION public._keep_safe_save_receipt_30_days() IS
  'Keeps the receipts of the saves listed in _safe_save_id_field for 30 days.';

-- Copied from 20270417035000; the only change is the new row's id in the reply.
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
  v_inventory_id uuid;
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
  )
  RETURNING id INTO v_inventory_id;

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

  v_result := jsonb_build_object('success', true, 'inventory_id', v_inventory_id);

  IF p_idempotency_key IS NOT NULL THEN
    PERFORM save_idempotency(p_idempotency_key, 'manual_inventory_add', v_result);
  END IF;

  RETURN v_result;
END;
$function$;

REVOKE ALL ON FUNCTION public._manual_inventory_add_replay_impl_20261015(uuid, text, numeric, text, uuid, text, numeric, text, numeric, numeric)
  FROM PUBLIC, anon, authenticated, service_role;

DO $postflight$
DECLARE
  v_wrong text;
BEGIN
  SELECT string_agg(want.signature, ', ') INTO v_wrong FROM (VALUES
      ('public._safe_save_id_field(text)', false, 'i', ARRAY['postgres', 'service_role']),
      ('public.get_request_status(text)', true, 'v', ARRAY['authenticated', 'postgres']),
      ('public._keep_safe_save_receipt_30_days()', false, 'v', ARRAY['postgres']),
      ('public._manual_inventory_add_replay_impl_20261015(uuid,text,numeric,text,uuid,text,numeric,text,numeric,numeric)', true, 'v', ARRAY['postgres']),
      -- Not changed here, but this file relies on who may run them.
      ('public.manual_inventory_add(uuid,text,numeric,text,uuid,text,numeric,text,numeric,numeric)', true, 'v', ARRAY['authenticated', 'postgres', 'service_role']),
      ('public.release_inventory_hold(uuid,uuid,text)', true, 'v', ARRAY['authenticated', 'postgres', 'service_role']),
      ('public.retire_inventory_item(uuid,uuid,text)', true, 'v', ARRAY['authenticated', 'postgres', 'service_role'])
    ) AS want(signature, definer, volatility, callers)
    WHERE NOT EXISTS (
      SELECT 1 FROM pg_proc p
       WHERE p.oid = to_regprocedure(want.signature) AND p.proowner = 'postgres'::regrole
         AND p.prosecdef = want.definer AND p.provolatile = want.volatility::"char"
         AND p.proconfig = ARRAY['search_path=public, pg_temp']::text[]
         AND ARRAY(SELECT DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END
                     FROM aclexplode(p.proacl) a WHERE a.privilege_type = 'EXECUTE' ORDER BY 1) = want.callers);
  IF v_wrong IS NOT NULL OR (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname IN (
       '_safe_save_id_field', 'get_request_status', '_keep_safe_save_receipt_30_days',
       '_manual_inventory_add_replay_impl_20261015')) <> 4 THEN
    RAISE EXCEPTION 'SAFE_SAVE_INVENTORY_POSTFLIGHT: not as written: %', COALESCE(v_wrong, 'an extra overload');
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger t
     WHERE t.tgrelid = 'public.idempotency_keys'::regclass AND t.tgname = 'keep_safe_save_receipt_30_days'
       AND t.tgenabled = 'O' AND NOT t.tgisinternal
       AND t.tgfoid = 'public._keep_safe_save_receipt_30_days()'::regprocedure
       AND pg_get_triggerdef(t.oid) = 'CREATE TRIGGER keep_safe_save_receipt_30_days BEFORE INSERT ON public.idempotency_keys '
         || 'FOR EACH ROW WHEN ((_safe_save_id_field(new.operation) IS NOT NULL)) EXECUTE FUNCTION _keep_safe_save_receipt_30_days()'
  ) THEN
    RAISE EXCEPTION 'SAFE_SAVE_INVENTORY_POSTFLIGHT: the 30-day receipt trigger is not as written';
  END IF;
END
$postflight$;
