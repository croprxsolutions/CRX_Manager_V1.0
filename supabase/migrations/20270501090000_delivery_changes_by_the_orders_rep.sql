-- Written 2026-12-22. STATUS: NOT APPLIED (local candidate). Apply status is tracked only in
-- docs/reference/migrations.d/20270501090000_delivery_changes_by_the_orders_rep.md.
--
-- WHY (Mason, 2026-12-22): a delivery is changed by its order's own sales rep or an admin.
--
-- WHAT: for a sales rep, edit_delivery, reassign_delivery, cancel_delivery and batch_cancel_deliveries refuse a delivery whose
--   order names another rep (DELIVERY_OTHER_REP, 42501). An order that names no rep is open to any rep. Admins, and drivers
--   taking an open delivery, are unchanged. A bulk cancel is checked whole, before anything is cancelled.
--   The rep is orders.salesman_id, read by the server; the request only names the delivery.
--   The two cancel functions also read the caller again after waiting for the request key, as the other two already do, and
--   take their delivery and order locks up front (for admins too; same order, same DELIVERY_ORDER_BUSY_RETRY answer).
--   For a sales rep, an edit or driver change holds the order's rep still until it is saved (busy answer as for a cancel).
--   An exact repeat of a finished edit or cancel returns its saved answer straight away, as reassign_delivery already does.
--
-- NOT CHANGED: batch_reschedule_deliveries (any rep may move the date), starting, completing, voiding and follow-ups; what an
--   edit or a cancel does; every *_replay_impl_* body; every signature, grant, table, row and policy.
--
-- HOW: the four bodies are the current ones (edit_delivery and reassign_delivery from 20270429220200, cancel_delivery from
--   20261019235000, batch_cancel_deliveries from 20261016140000) with only the blocks that open with a 20270501090000 comment added.
--
-- ROLLBACK (its own reviewed migration): re-create the four functions from the files just named (as CREATE OR
--   REPLACE), then drop _guard_rep_edit_20270501, _guard_rep_cancel_20270501 and
--   _delivery_of_other_rep_20270501. It must refuse if a body is not the one this file installed. No data to restore.
--
-- idempotency-body-check: exempt -- each wrapper checks the key (check_idempotency_intent) and its impl records it, unchanged.
--
-- ORDERING: after 20270429220200, which must be applied first (preflight refuses otherwise). Not re-runnable.

SET LOCAL lock_timeout = '5s';

DO $preflight$
DECLARE
  v_fn record;
  v_oid oid;
BEGIN
  FOR v_fn IN SELECT * FROM (VALUES
      ('public.edit_delivery(uuid,uuid,date,text,text,text,uuid,text,text,jsonb,uuid,text,boolean,uuid,text[],timestamptz)', '2b147a27b39a426b696af42b45cdd9d7'),
      ('public.reassign_delivery(uuid,uuid,uuid,text)', '5e36e69963b7af8d2190b40d86ed011e'),
      ('public.cancel_delivery(uuid,text,uuid,text)', '40fa15ede5e9a1014cf6f3711fc3ced8'),
      ('public.batch_cancel_deliveries(uuid[],text,uuid,text)', 'e3670efcd4e7083ea4acfee547b9df37')) f(signature, body_md5)
  LOOP
    v_oid := to_regprocedure(v_fn.signature);
    IF v_oid IS NULL OR (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = split_part(split_part(v_fn.signature, '(', 1), '.', 2)) <> 1
       OR (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc WHERE oid = v_oid) IS DISTINCT FROM v_fn.body_md5
       OR NOT (SELECT prosecdef FROM pg_proc WHERE oid = v_oid)
       OR (SELECT proconfig FROM pg_proc WHERE oid = v_oid) IS DISTINCT FROM ARRAY['search_path=public, pg_temp']::text[]
       OR (SELECT array_agg(g.who ORDER BY g.who) FROM (
             SELECT DISTINCT CASE WHEN a.grantee = p.proowner THEN 'owner' WHEN a.grantee = 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END AS who
               FROM pg_proc p, aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a
              WHERE p.oid = v_oid AND a.privilege_type = 'EXECUTE') g) IS DISTINCT FROM ARRAY['authenticated', 'owner', 'service_role']::text[] THEN
      RAISE EXCEPTION 'DELIVERY_ORDERS_REP_PREFLIGHT: % is not the reviewed function (missing, changed, or different grants)', v_fn.signature;
    END IF;
  END LOOP;
  IF to_regproc('public._delivery_of_other_rep_20270501') IS NOT NULL OR to_regproc('public._guard_rep_cancel_20270501') IS NOT NULL
     OR to_regproc('public._guard_rep_edit_20270501') IS NOT NULL THEN
    RAISE EXCEPTION 'DELIVERY_ORDERS_REP_PREFLIGHT: already applied';
  END IF;
  -- The cancel bodies the new check relies on: they take the same locks, and refuse a deleted delivery.
  IF (SELECT count(*) FROM pg_proc WHERE oid IN (to_regprocedure('public._cancel_delivery_replay_impl_20261015(uuid,text,uuid,text)'),
                                                 to_regprocedure('public._batch_cancel_deliveries_replay_impl_20261015(uuid[],text,uuid,text)'))
         AND md5(replace(prosrc, chr(13), '')) IN ('837db9eafbea4f5e10ecf5f194afe79a', 'b9882f660eb73d40a432f3aef1279e51')) <> 2 THEN
    RAISE EXCEPTION 'DELIVERY_ORDERS_REP_PREFLIGHT: an internal cancel function is not the reviewed one';
  END IF;
  -- 20270429220200 also closed direct updates of a delivery row, which would go around this rule.
  IF has_any_column_privilege('authenticated', 'public.deliveries', 'UPDATE') THEN
    RAISE EXCEPTION 'DELIVERY_ORDERS_REP_PREFLIGHT: signed-in users can still update deliveries directly; apply 20270429220200 first';
  END IF;
  IF has_any_column_privilege('authenticated', 'public.delivery_items', 'INSERT, UPDATE') OR has_table_privilege('authenticated', 'public.delivery_items', 'DELETE') THEN
    RAISE EXCEPTION 'DELIVERY_ORDERS_REP_PREFLIGHT: signed-in users can write delivery lines directly';
  END IF;
  -- The order's rep must be a field a sales rep cannot rewrite on a named order.
  IF NOT EXISTS (SELECT 1 FROM pg_trigger t JOIN pg_proc f ON f.oid = t.tgfoid
                  WHERE t.tgrelid = 'public.orders'::regclass AND t.tgname = 'orders_guard_rep_salesman_20261015' AND t.tgenabled = 'O'
                    AND md5(replace(f.prosrc, chr(13), '')) = 'e78ccf6658ff1b01309a89c0eaa8d77c') THEN
    RAISE EXCEPTION 'DELIVERY_ORDERS_REP_PREFLIGHT: the guard on orders.salesman_id is missing or changed';
  END IF;
END;
$preflight$;

-- True when the caller is a sales rep and the delivery's order names a different rep. Internal: called only by the functions below.
CREATE FUNCTION public._delivery_of_other_rep_20270501(p_delivery_id uuid, p_actor uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  SELECT EXISTS (
    SELECT 1
      FROM public.deliveries d
      JOIN public.orders o ON o.id = d.order_id
      JOIN public.profiles p ON p.id = p_actor
     WHERE d.id = p_delivery_id AND p.role = 'sales_rep'
       AND o.salesman_id IS NOT NULL AND o.salesman_id <> p_actor);
$function$;
REVOKE ALL ON FUNCTION public._delivery_of_other_rep_20270501(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;

-- For an edit or a driver change: holds the order's rep still, then refuses a sales rep's change to another rep's delivery. Internal, as above.
CREATE FUNCTION public._guard_rep_edit_20270501(p_delivery_id uuid, p_actor uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_order_id uuid;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = p_actor AND role = 'sales_rep') THEN
    RETURN;
  END IF;
  -- The caller already holds the delivery. One that did not exist then is held here, or refused, so none is changed unchecked.
  SELECT order_id INTO v_order_id FROM public.deliveries WHERE id = p_delivery_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Delivery not found' USING ERRCODE = 'P0002';
  END IF;
  -- The order's rep is held until this save ends. The delivery is held, so this never waits: while the order is
  -- being changed the answer is the one a cancel gives. Shared, so edits of two deliveries on one order do not collide.
  BEGIN
    PERFORM 1 FROM public.orders WHERE id = v_order_id FOR SHARE NOWAIT;
  EXCEPTION WHEN lock_not_available THEN
    RAISE EXCEPTION 'DELIVERY_ORDER_BUSY_RETRY';
  END;
  IF public._delivery_of_other_rep_20270501(p_delivery_id, p_actor) THEN
    RAISE EXCEPTION 'DELIVERY_OTHER_REP: this delivery is on another sales rep''s order' USING ERRCODE = '42501';
  END IF;
END;
$function$;
REVOKE ALL ON FUNCTION public._guard_rep_edit_20270501(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Locks what a cancel is about to change, one delivery or many, and refuses a sales rep's before anything is cancelled. Internal, as above.
CREATE FUNCTION public._guard_rep_cancel_20270501(p_delivery_ids uuid[], p_actor uuid)
RETURNS uuid[]
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_ids uuid[];
  v_others text;
BEGIN
  -- The locks the cancel body takes, in its order: deliveries by id, then the order of each one it can cancel, without
  -- waiting. Every named delivery is locked, so none can become cancellable, or change order, after the check.
  -- Taken for an admin too, so two bulk cancels that overlap queue up instead of deadlocking.
  SELECT array_agg(l.id) INTO v_ids
    FROM (SELECT id FROM public.deliveries WHERE id = ANY (p_delivery_ids) ORDER BY id FOR UPDATE) l;
  BEGIN
    PERFORM 1 FROM public.orders o
     WHERE o.id IN (SELECT d.order_id FROM public.deliveries d
                     WHERE d.id = ANY (v_ids) AND d.deleted_at IS NULL AND d.status IN ('scheduled', 'in_progress'))
     ORDER BY o.id FOR UPDATE NOWAIT;
  EXCEPTION WHEN lock_not_available THEN
    RAISE EXCEPTION 'DELIVERY_ORDER_BUSY_RETRY';
  END;
  SELECT string_agg(COALESCE(NULLIF(btrim(d.delivery_number), ''), d.id::text), ', ' ORDER BY d.delivery_number, d.id)
    INTO v_others
    FROM public.deliveries d
   WHERE d.id = ANY (v_ids) AND d.deleted_at IS NULL AND d.status IN ('scheduled', 'in_progress')
     AND public._delivery_of_other_rep_20270501(d.id, p_actor);
  IF v_others IS NOT NULL THEN
    RAISE EXCEPTION 'DELIVERY_OTHER_REP: nothing was cancelled; on another sales rep''s order: %', v_others USING ERRCODE = '42501';
  END IF;
  -- Only the deliveries locked and checked here go on to be cancelled: one created a moment later is not among them. When
  -- none exists the answer is one NULL, which matches no delivery, so the cancel answers as it does for missing ones.
  RETURN COALESCE(v_ids, CASE WHEN cardinality(p_delivery_ids) > 0 THEN ARRAY[NULL::uuid] ELSE p_delivery_ids END);
END;
$function$;
REVOKE ALL ON FUNCTION public._guard_rep_cancel_20270501(uuid[], uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.edit_delivery(
  p_delivery_id uuid,
  p_assigned_driver uuid DEFAULT NULL::uuid,
  p_scheduled_date date DEFAULT NULL::date,
  p_scheduled_time text DEFAULT NULL::text,
  p_delivery_window_start text DEFAULT NULL::text,
  p_delivery_window_end text DEFAULT NULL::text,
  p_delivery_address_id uuid DEFAULT NULL::uuid,
  p_delivery_notes text DEFAULT NULL::text,
  p_priority text DEFAULT NULL::text,
  p_items jsonb DEFAULT NULL::jsonb,
  p_performed_by uuid DEFAULT NULL::uuid,
  p_idempotency_key text DEFAULT NULL::text,
  p_clear_driver boolean DEFAULT false,
  p_expected_driver uuid DEFAULT NULL::uuid,
  p_clear_fields text[] DEFAULT NULL::text[],
  p_expected_updated_at timestamptz DEFAULT NULL::timestamptz
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_fingerprint text;
  v_replay jsonb;
  v_result jsonb;
  v_old_lines jsonb;   -- 20270104120000
  v_before jsonb;      -- 20270104120000
  v_old record;        -- 20270104120000
  v_new_id uuid;       -- 20270104120000
  v_kept jsonb := '[]'::jsonb;     -- 20270104120000
  v_dropped jsonb := '[]'::jsonb;  -- 20270104120000
  v_seq bigint;        -- 20270104120000
  v_cleared_from uuid; -- 20270225170000
  v_number text;       -- 20270225170000
  v_status text;       -- 20270225170000
  v_deleted timestamptz; -- 20270225170000
  v_role text;         -- 20270225170000
  v_denied text[];     -- 20270225170000
BEGIN
  IF p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED: edit_delivery requires p_idempotency_key' USING ERRCODE = '22023';
  END IF;
  -- The body's first steps, in its order and with its messages.
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF p_performed_by IS NOT NULL AND p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = v_actor AND is_active = true AND role IN ('admin', 'sales_rep')) THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE';
  END IF;
  -- 20270429220200 (Mason, 2026-12-21): every edit needs the Deliveries page, as unassigning a driver already does. An
  -- admin always passes. Before the replay lookup, as in create_followup_delivery, so losing the page refuses a replay too.
  IF EXISTS (SELECT 1 FROM public.profiles WHERE id = v_actor AND role = 'sales_rep' AND 'deliveries' = ANY (denied_pages)) THEN
    RAISE EXCEPTION 'PAGE_ACCESS_DENIED: deliveries' USING ERRCODE = '42501';
  END IF;
  -- 20270225170000: Unassigned is its own choice; a request cannot name a driver and clear it at once.
  IF p_clear_driver IS TRUE AND p_assigned_driver IS NOT NULL THEN
    RAISE EXCEPTION 'DRIVER_CONFLICT: pick a driver or Unassigned, not both' USING ERRCODE = '22023';
  END IF;
  -- 20270226163000: Unassigned names the driver the form showed, so it never clears one assigned since.
  IF p_clear_driver IS TRUE AND p_expected_driver IS NULL THEN
    RAISE EXCEPTION 'DRIVER_EXPECTED_REQUIRED: Unassigned must name the driver it replaces' USING ERRCODE = '22023';
  END IF;
  IF p_clear_driver IS NOT TRUE AND p_expected_driver IS NOT NULL THEN
    RAISE EXCEPTION 'DRIVER_EXPECTED_UNUSED: the expected driver is only for Unassigned' USING ERRCODE = '22023';
  END IF;
  -- 20270429220200: a field the form emptied is cleared by name (the body keeps a field it is not given). Only these
  -- four fields, and never one the same request also sets.
  IF p_clear_fields IS NOT NULL THEN
    IF NOT (p_clear_fields <@ ARRAY['address', 'time', 'window', 'notes']::text[]) THEN
      RAISE EXCEPTION 'CLEAR_FIELDS_INVALID: clear only address, time, window or notes' USING ERRCODE = '22023';
    END IF;
    IF ('address' = ANY (p_clear_fields) AND p_delivery_address_id IS NOT NULL)
       OR ('time' = ANY (p_clear_fields) AND p_scheduled_time IS NOT NULL)
       OR ('window' = ANY (p_clear_fields) AND (p_delivery_window_start IS NOT NULL OR p_delivery_window_end IS NOT NULL))
       OR ('notes' = ANY (p_clear_fields) AND p_delivery_notes IS NOT NULL) THEN
      RAISE EXCEPTION 'CLEAR_FIELDS_CONFLICT: a field cannot be set and cleared in one save' USING ERRCODE = '22023';
    END IF;
  END IF;
  v_fingerprint := public._replay_fingerprint_20261015(jsonb_build_object(
    'actor_id', v_actor, 'delivery_id', p_delivery_id,
    'assigned_driver', p_assigned_driver, 'scheduled_date', p_scheduled_date,
    'scheduled_time', p_scheduled_time, 'delivery_window_start', p_delivery_window_start,
    'delivery_window_end', p_delivery_window_end, 'delivery_address_id', p_delivery_address_id,
    'delivery_notes', p_delivery_notes, 'priority', p_priority, 'items', p_items)
    -- 20270225170000: added only when set, so every request without it keeps its earlier fingerprint.
    || CASE WHEN p_clear_driver IS TRUE
            THEN jsonb_build_object('clear_driver', true, 'expected_driver', p_expected_driver) ELSE '{}'::jsonb END
    -- 20270429220200: added only when set, so every request without them keeps its earlier fingerprint.
    || CASE WHEN COALESCE(cardinality(p_clear_fields), 0) > 0 THEN jsonb_build_object('clear_fields', (SELECT jsonb_agg(DISTINCT f ORDER BY f) FROM unnest(p_clear_fields) f)) ELSE '{}'::jsonb END
    || CASE WHEN p_expected_updated_at IS NOT NULL
            THEN jsonb_build_object('expected_updated_at', to_char(p_expected_updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US'))
            ELSE '{}'::jsonb END);
  v_replay := public.check_idempotency_intent(p_idempotency_key, 'edit_delivery', v_actor, v_fingerprint);
  IF v_replay IS NOT NULL AND jsonb_typeof(v_replay -> 'result') IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'IDEMPOTENCY_RESULT_INVALID';
  END IF;
  -- 20270104120000 (Brand PR B): lock the delivery, then copy its lines and picks before the body may delete them
  -- (the pick key cascades), so no save can slip between the copy and the delete.
  IF v_replay IS NULL THEN
    PERFORM 1 FROM public.deliveries WHERE id = p_delivery_id FOR UPDATE;
  END IF;
  -- 20270429220200: this call may have waited for the key or the delivery, so the caller is read again, FOR SHARE, as
  -- Unassigned does: an access change made while it waited is seen, by a repeat of a finished save too, and a later one waits.
  SELECT pr.role, pr.denied_pages INTO v_role, v_denied
    FROM public.profiles pr WHERE pr.id = v_actor AND pr.is_active = true FOR SHARE;
  IF v_role IS DISTINCT FROM 'admin' AND v_role IS DISTINCT FROM 'sales_rep' THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE';
  END IF;
  IF v_role = 'sales_rep' AND 'deliveries' = ANY (COALESCE(v_denied, '{}'::text[])) THEN
    RAISE EXCEPTION 'PAGE_ACCESS_DENIED: deliveries' USING ERRCODE = '42501';
  END IF;
  -- 20270501090000: an exact repeat of a finished save writes nothing and gets its saved answer here, whoever the order's rep is now.
  IF v_replay IS NOT NULL THEN
    RETURN v_replay -> 'result';
  END IF;
  IF v_replay IS NULL THEN
    IF EXISTS (SELECT 1 FROM public.deliveries WHERE id = p_delivery_id AND deleted_at IS NOT NULL) THEN
      RAISE EXCEPTION 'Delivery not found' USING ERRCODE = 'P0002';
    END IF;
    -- 20270501090000 (Mason, 2026-12-22): a sales rep edits only deliveries on their own order, or on one that names no rep. Checked
    -- after the delivery lock, with the caller's profile row held; the order's rep cannot change until this save ends.
    PERFORM public._guard_rep_edit_20270501(p_delivery_id, v_actor);
    -- 20270429220200: a form opened before another save (or a driver's start) must not put back what that save changed.
    -- Read under the lock just taken; a missing delivery still reports 'Delivery not found' from the body.
    IF p_expected_updated_at IS NOT NULL AND EXISTS (
         SELECT 1 FROM public.deliveries WHERE id = p_delivery_id AND updated_at IS DISTINCT FROM p_expected_updated_at) THEN
      RAISE EXCEPTION 'DELIVERY_CHANGED: the delivery was changed since the form opened; reload and try again'
        USING ERRCODE = '22023';
    END IF;
    v_before := public._delivery_brand_rows(p_delivery_id);
    SELECT COALESCE(jsonb_agg(jsonb_build_object('id', di.id, 'order_item_id', di.order_item_id,
             'product_id', di.product_id, 'quantity', di.quantity, 'unit_size', di.unit_size,
             'tote_number', di.tote_number, 'notes', di.notes,
             'picks', public._delivery_brand_rows(p_delivery_id, ARRAY[di.id])) ORDER BY di.id), '[]'::jsonb)
      INTO v_old_lines
      FROM public.delivery_items di WHERE di.delivery_id = p_delivery_id;
  END IF;
  PERFORM set_config('crx.delivery_brand_edit', 'on', true);  -- 20270104120000: this wrapper records the edit
  v_result := public._edit_delivery_replay_impl_20261015(
    p_delivery_id, p_assigned_driver, p_scheduled_date, p_scheduled_time, p_delivery_window_start,
    p_delivery_window_end, p_delivery_address_id, p_delivery_notes, p_priority, p_items,
    p_performed_by, p_idempotency_key);
  PERFORM set_config('crx.delivery_brand_edit', '', true);
  -- 20270429220200: the body re-creates every line without its tote number or note. A line keeps both when exactly one
  -- old and one new line share its order item and product (the quantity or unit may have changed); otherwise they are
  -- left empty, never guessed.
  IF v_replay IS NULL AND (v_result ->> 'items_changed')::boolean IS TRUE THEN
    UPDATE public.delivery_items n
       SET tote_number = o.tote_number, notes = o.notes
      FROM (SELECT (x ->> 'order_item_id')::uuid AS order_item_id, (x ->> 'product_id')::uuid AS product_id,
                   x ->> 'tote_number' AS tote_number, x ->> 'notes' AS notes,
                   count(*) OVER (PARTITION BY x ->> 'order_item_id', x ->> 'product_id') AS same_old
              FROM jsonb_array_elements(v_old_lines) x) o
     WHERE n.delivery_id = p_delivery_id AND o.same_old = 1 AND (o.tote_number IS NOT NULL OR o.notes IS NOT NULL)
       AND n.order_item_id IS NOT DISTINCT FROM o.order_item_id AND n.product_id = o.product_id
       AND (SELECT count(*) FROM public.delivery_items m
             WHERE m.delivery_id = p_delivery_id AND m.order_item_id IS NOT DISTINCT FROM o.order_item_id
               AND m.product_id = o.product_id) = 1;
  END IF;
  -- 20270429220200: clear the fields the form emptied (the body keeps a field it is not given).
  IF v_replay IS NULL AND COALESCE(cardinality(p_clear_fields), 0) > 0 THEN
    UPDATE public.deliveries SET
      delivery_address_id = CASE WHEN 'address' = ANY (p_clear_fields) THEN NULL ELSE delivery_address_id END,
      scheduled_time = CASE WHEN 'time' = ANY (p_clear_fields) THEN NULL ELSE scheduled_time END,
      delivery_window_start = CASE WHEN 'window' = ANY (p_clear_fields) THEN NULL ELSE delivery_window_start END,
      delivery_window_end = CASE WHEN 'window' = ANY (p_clear_fields) THEN NULL ELSE delivery_window_end END,
      delivery_notes = CASE WHEN 'notes' = ANY (p_clear_fields) THEN NULL ELSE delivery_notes END
    WHERE id = p_delivery_id;
  END IF;
  -- 20270225170000: the body keeps the driver when none is named; Unassigned clears it here, under the delivery lock
  -- taken above and after the body's status check, and tells the driver who had it. A replay changes nothing.
  IF v_replay IS NULL AND p_clear_driver IS TRUE THEN
    SELECT d.assigned_driver, d.delivery_number, d.status, d.deleted_at INTO v_cleared_from, v_number, v_status, v_deleted
      FROM public.deliveries d WHERE d.id = p_delivery_id;
    IF v_deleted IS NOT NULL THEN
      RAISE EXCEPTION 'Delivery not found' USING ERRCODE = 'P0002';
    END IF;
    -- Clearing releases the delivery to the driver pickup list. The caller is re-read here, FOR SHARE, so a role change
    -- or deactivation made while this save waited is seen and any later one waits for it: only an active admin, or an
    -- active sales rep whose Deliveries page is on, may clear.
    SELECT pr.role, pr.denied_pages INTO v_role, v_denied
      FROM public.profiles pr WHERE pr.id = v_actor AND pr.is_active = true FOR SHARE;
    IF v_role IS DISTINCT FROM 'admin' AND v_role IS DISTINCT FROM 'sales_rep' THEN
      RAISE EXCEPTION 'INSUFFICIENT_ROLE: only an active admin or sales rep can unassign a driver' USING ERRCODE = '42501';
    END IF;
    IF v_role = 'sales_rep' AND 'deliveries' = ANY (COALESCE(v_denied, '{}'::text[])) THEN
      RAISE EXCEPTION 'PAGE_DENIED: the Deliveries page is turned off for this user' USING ERRCODE = '42501';
    END IF;
    -- 20270226163000: read under the delivery lock taken above, so no reassignment can slip in before the clear.
    IF v_cleared_from IS DISTINCT FROM p_expected_driver THEN
      RAISE EXCEPTION 'DRIVER_CHANGED: the driver was changed since the form opened; reload and try again'
        USING ERRCODE = '40001';
    END IF;
    -- Completion checks compare the caller with assigned_driver; a started delivery must never be left with none.
    IF v_status = 'in_progress' THEN
      RAISE EXCEPTION 'DRIVER_CLEAR_STARTED: a started delivery cannot be unassigned; assign another driver instead'
        USING ERRCODE = '22023';
    END IF;
    IF v_cleared_from IS NOT NULL THEN
      UPDATE public.deliveries SET assigned_driver = NULL WHERE id = p_delivery_id;
      INSERT INTO public.notifications (user_id, title, message, notification_type, related_entity_type, related_entity_id)
      VALUES (v_cleared_from, 'Delivery Unassigned', 'Delivery ' || v_number || ' is no longer assigned to you.',
              'delivery_update', 'delivery', p_delivery_id);
    END IF;
  END IF;
  -- 20270104120000: a line whose order item, product, quantity and unit size are unchanged keeps its picks (with
  -- their entry and review history) under its new id, when exactly one old line and one new line share those four
  -- values; otherwise its picks are dropped and listed, never guessed. One 'edited' event either way.
  IF v_replay IS NULL AND (v_result ->> 'items_changed')::boolean IS TRUE THEN
    FOR v_old IN
      SELECT (o ->> 'id')::uuid AS id, (o ->> 'order_item_id')::uuid AS order_item_id,
             (o ->> 'product_id')::uuid AS product_id, (o ->> 'quantity')::numeric AS quantity,
             o ->> 'unit_size' AS unit_size, o -> 'picks' AS picks
        FROM jsonb_array_elements(v_old_lines) o
       WHERE jsonb_array_length(o -> 'picks') > 0
       ORDER BY (o ->> 'id')
    LOOP
      v_new_id := NULL;
      IF (SELECT count(*) FROM jsonb_array_elements(v_old_lines) x
           WHERE (x ->> 'order_item_id') IS NOT DISTINCT FROM v_old.order_item_id::text
             AND (x ->> 'product_id')::uuid = v_old.product_id AND (x ->> 'quantity')::numeric = v_old.quantity
             AND (x ->> 'unit_size') IS NOT DISTINCT FROM v_old.unit_size) = 1
         AND (SELECT count(*) FROM public.delivery_items di
               WHERE di.delivery_id = p_delivery_id AND di.order_item_id IS NOT DISTINCT FROM v_old.order_item_id
                 AND di.product_id = v_old.product_id AND di.quantity = v_old.quantity
                 AND di.unit_size IS NOT DISTINCT FROM v_old.unit_size) = 1 THEN
        v_new_id := (SELECT di.id FROM public.delivery_items di
                      WHERE di.delivery_id = p_delivery_id AND di.order_item_id IS NOT DISTINCT FROM v_old.order_item_id
                        AND di.product_id = v_old.product_id AND di.quantity = v_old.quantity
                        AND di.unit_size IS NOT DISTINCT FROM v_old.unit_size);
      END IF;
      IF v_new_id IS NULL THEN
        v_dropped := v_dropped || jsonb_build_array(jsonb_build_object('old_delivery_item_id', v_old.id,
          'order_item_id', v_old.order_item_id, 'product_id', v_old.product_id));
      ELSE
        INSERT INTO public.delivery_item_brands
          (delivery_item_id, delivery_id, product_id, source, parent_id, parent_brand_id, legacy_brand_id, brand_name,
           epa_registration, manufacturer, signal_word, quantity, review_state, review_note, review_brand_ref,
           review_reason, reviewed_by, reviewed_at, entered_by, entered_at)
        SELECT v_new_id, p_delivery_id, v_old.product_id, r ->> 'source', (r ->> 'parent_id')::uuid,
               (r ->> 'parent_brand_id')::uuid, (r ->> 'legacy_brand_id')::uuid, r ->> 'brand_name',
               r ->> 'epa_registration', r ->> 'manufacturer', r ->> 'signal_word', (r ->> 'quantity')::numeric,
               r ->> 'review_state', r ->> 'review_note', (r ->> 'review_brand_ref')::uuid, r ->> 'review_reason',
               (r ->> 'reviewed_by')::uuid, (r ->> 'reviewed_at')::timestamptz,
               (r ->> 'entered_by')::uuid, (r ->> 'entered_at')::timestamptz
          FROM jsonb_array_elements(v_old.picks) r;
        v_kept := v_kept || jsonb_build_array(jsonb_build_object('old_delivery_item_id', v_old.id,
          'delivery_item_id', v_new_id));
      END IF;
    END LOOP;
    v_seq := public._delivery_brand_event(p_delivery_id, 'edited', NULL, NULL, v_before,
      public._delivery_brand_rows(p_delivery_id), jsonb_build_object('kept', v_kept, 'dropped', v_dropped));
    v_result := v_result || jsonb_build_object('brand_picks_kept', v_kept, 'brand_lines_dropped', v_dropped,
      'brand_event_seq', v_seq);
    -- A replay returns the same answer: the body's receipt (written above, bound below) carries the brand fields.
    UPDATE public.idempotency_keys SET result = v_result
     WHERE idempotency_key = p_idempotency_key AND operation = 'edit_delivery'
       AND request_actor_id IS NULL AND request_fingerprint IS NULL;
  END IF;
  IF v_replay IS NULL THEN
    PERFORM public._bind_replay_receipt_20261015(p_idempotency_key, 'edit_delivery', v_fingerprint);
  END IF;
  RETURN v_result;
END;
$function$;

-- caller-analysis: edit_delivery :: called by src/pages/DeliveryDetail.tsx (signed-in staff, authenticated); grants restated as they are
REVOKE ALL ON FUNCTION public.edit_delivery(uuid, uuid, date, text, text, text, uuid, text, text, jsonb, uuid, text, boolean, uuid, text[], timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.edit_delivery(uuid, uuid, date, text, text, text, uuid, text, text, jsonb, uuid, text, boolean, uuid, text[], timestamptz) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.reassign_delivery(
  p_delivery_id uuid,
  p_new_driver uuid,
  p_performed_by uuid DEFAULT NULL::uuid,
  p_idempotency_key text DEFAULT NULL::text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_is_office boolean;
  v_owner uuid;
  v_fingerprint text;
  v_replay jsonb;
  v_result jsonb;
BEGIN
  IF p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED: reassign_delivery requires p_idempotency_key' USING ERRCODE = '22023';
  END IF;
  -- The body's first steps, in its order and with its messages.
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'AUTH_REQUIRED';
  END IF;
  IF p_performed_by IS NOT NULL AND p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH';
  END IF;
  v_is_office := EXISTS (
    SELECT 1 FROM public.profiles WHERE id = v_actor AND is_active = true
      AND role IN ('admin', 'sales_rep')
  );
  -- #2018: a driver (active, not denied the Deliveries page) may assign a delivery only to themself.
  IF NOT v_is_office AND (NOT EXISTS (
       SELECT 1 FROM public.profiles WHERE id = v_actor AND is_active = true AND role = 'driver'
         AND NOT COALESCE('deliveries' = ANY (denied_pages), false)
     ) OR p_new_driver IS DISTINCT FROM v_actor) THEN
    RAISE EXCEPTION 'Not authorized to reassign deliveries';
  END IF;
  -- 20270429220200 (Mason, 2026-12-21): changing the driver is an edit, so a sales rep needs the Deliveries page too.
  IF EXISTS (SELECT 1 FROM public.profiles WHERE id = v_actor AND role = 'sales_rep' AND 'deliveries' = ANY (denied_pages)) THEN
    RAISE EXCEPTION 'PAGE_ACCESS_DENIED: deliveries' USING ERRCODE = '42501';
  END IF;
  v_fingerprint := public._replay_fingerprint_20261015(jsonb_build_object(
    'actor_id', v_actor, 'delivery_id', p_delivery_id, 'new_driver', p_new_driver));
  v_replay := public.check_idempotency_intent(p_idempotency_key, 'reassign_delivery', v_actor, v_fingerprint);
  IF v_replay IS NOT NULL AND jsonb_typeof(v_replay -> 'result') IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'IDEMPOTENCY_RESULT_INVALID';
  END IF;
  -- #2018: the key lock above may have waited. An office caller must still be an active admin or sales rep now, and
  -- their profile row is held until commit, so a role change or deactivation made meanwhile is honored.
  IF v_is_office THEN
    PERFORM 1 FROM public.profiles WHERE id = v_actor AND is_active = true AND role IN ('admin', 'sales_rep')
      FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Not authorized to reassign deliveries';
    END IF;
    -- 20270429220200: and, for a sales rep, still have the Deliveries page.
    IF EXISTS (SELECT 1 FROM public.profiles WHERE id = v_actor AND role = 'sales_rep' AND 'deliveries' = ANY (denied_pages)) THEN
      RAISE EXCEPTION 'PAGE_ACCESS_DENIED: deliveries' USING ERRCODE = '42501';
    END IF;
    -- 20270429220200: a deleted delivery is refused here as on the driver's path, under the delivery lock.
    IF v_replay IS NULL THEN
      PERFORM 1 FROM public.deliveries WHERE id = p_delivery_id AND deleted_at IS NULL FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Delivery not found';
      END IF;
      -- 20270501090000 (Mason, 2026-12-22): a sales rep changes the driver only on their own order, or on one that names no rep.
      PERFORM public._guard_rep_edit_20270501(p_delivery_id, v_actor);
    END IF;
  END IF;
  -- #2018: a bound retry (same key, caller and request) returns its stored result here. The body re-checks
  -- "unassigned" for a driver, so a driver's retry after a lost reply would otherwise be refused, not replayed.
  -- A driver's replay is returned only while the delivery is still theirs, so the screen never says "assigned to
  -- you" for one dispatch has since moved; otherwise the current state wins.
  IF v_replay IS NOT NULL THEN
    -- Delivery row first, then the driver's profile: the same order as the fresh take, so a dispatch change that
    -- holds this delivery and then edits the driver cannot deadlock with a retry.
    IF NOT v_is_office THEN
      -- FOR SHARE waits for an open dispatch change to this delivery, then re-reads it.
      PERFORM 1 FROM public.deliveries WHERE id = p_delivery_id AND deleted_at IS NULL AND assigned_driver = v_actor
        AND status IN ('scheduled', 'in_progress')
        FOR SHARE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'This delivery was already taken or changed. Refresh the list.';
      END IF;
      -- The waits above may have let an access change in: re-check the driver's access and hold it until commit.
      PERFORM 1 FROM public.profiles WHERE id = v_actor AND is_active = true AND role = 'driver'
        AND NOT COALESCE('deliveries' = ANY (denied_pages), false)
        FOR SHARE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Not authorized to reassign deliveries';
      END IF;
    END IF;
    RETURN v_replay -> 'result';
  END IF;
  IF NOT v_is_office THEN
    -- #2018: lock the row before checking it (after the key lock, as the body does for admin and sales rep), so of
    -- two drivers taking one delivery at once the second waits, re-reads it as taken, and is refused.
    SELECT assigned_driver INTO v_owner FROM public.deliveries
     WHERE id = p_delivery_id AND deleted_at IS NULL AND status = 'scheduled'
       AND (assigned_driver IS NULL OR assigned_driver = v_actor)
     FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'This delivery was already taken or changed. Refresh the list.';
    END IF;
    -- The lock above may have waited: re-check the driver's access now, and hold their profile row until commit so
    -- an admin's deactivation or Deliveries denial cannot slip in before this take commits.
    PERFORM 1 FROM public.profiles WHERE id = v_actor AND is_active = true AND role = 'driver'
      AND NOT COALESCE('deliveries' = ANY (denied_pages), false)
      FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Not authorized to reassign deliveries';
    END IF;
    IF v_owner = v_actor THEN
      RAISE EXCEPTION 'This delivery is already assigned to you. Refresh the list.';
    END IF;
  END IF;
  v_result := public._reassign_delivery_replay_impl_20261015(p_delivery_id, p_new_driver, p_performed_by, p_idempotency_key);
  PERFORM public._bind_replay_receipt_20261015(p_idempotency_key, 'reassign_delivery', v_fingerprint);
  RETURN v_result;
END;
$function$;

-- caller-analysis: reassign_delivery :: called by src/pages/Deliveries.tsx and src/pages/DeliveryDetail.tsx (signed-in staff, authenticated); grants restated as they are
REVOKE ALL ON FUNCTION public.reassign_delivery(uuid, uuid, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reassign_delivery(uuid, uuid, uuid, text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.cancel_delivery(
  p_delivery_id uuid,
  p_cancel_reason text,
  p_performed_by uuid DEFAULT NULL::uuid,
  p_idempotency_key text DEFAULT NULL::text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_fingerprint text;
  v_replay jsonb;
  v_result jsonb;
BEGIN
  IF p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED: cancel_delivery requires p_idempotency_key' USING ERRCODE = '22023';
  END IF;
  -- Same tests and messages as the renamed body; the role check now runs before any replay.
  IF v_actor IS NULL THEN RAISE EXCEPTION 'authentication required'; END IF;
  IF p_performed_by IS NOT NULL AND v_actor IS DISTINCT FROM p_performed_by THEN RAISE EXCEPTION 'actor mismatch'; END IF;
  IF NOT EXISTS (SELECT 1 FROM profiles WHERE id = v_actor AND is_active = true AND role IN ('admin', 'sales_rep')) THEN
    RAISE EXCEPTION 'Not authorized to cancel deliveries';
  END IF;
  v_fingerprint := public._replay_fingerprint_20261015(jsonb_build_object(
    'actor_id', v_actor,
    'delivery_id', p_delivery_id,
    'cancel_reason', p_cancel_reason
  ));
  v_replay := public.check_idempotency_intent(p_idempotency_key, 'cancel_delivery', v_actor, v_fingerprint);
  IF v_replay IS NOT NULL AND jsonb_typeof(v_replay -> 'result') IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'IDEMPOTENCY_RESULT_INVALID';
  END IF;
  -- 20270501090000 (Mason, 2026-12-22): the key lock above may have waited. Read the caller again and hold their profile row until commit.
  PERFORM 1 FROM public.profiles WHERE id = v_actor AND is_active = true AND role IN ('admin', 'sales_rep') FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Not authorized to cancel deliveries';
  END IF;
  -- A sales rep cancels only deliveries on their own order, or on one that names no rep. Checked for the whole request
  -- before anything is cancelled, and only what was checked is cancelled. An exact repeat of a finished request writes nothing and gets its saved answer here.
  IF v_replay IS NOT NULL THEN
    RETURN v_replay -> 'result';
  END IF;
  p_delivery_id := (public._guard_rep_cancel_20270501(ARRAY[p_delivery_id], v_actor))[1];
  v_result := public._cancel_delivery_replay_impl_20261015(p_delivery_id, p_cancel_reason, p_performed_by, p_idempotency_key);
  IF v_replay IS NULL THEN
    PERFORM public._bind_replay_receipt_20261015(p_idempotency_key, 'cancel_delivery', v_fingerprint);
  END IF;
  RETURN v_result;
END;
$function$;

-- caller-analysis: cancel_delivery :: called by src/pages/DeliveryDetail.tsx (signed-in staff, authenticated); grants restated as they are
REVOKE ALL ON FUNCTION public.cancel_delivery(uuid, text, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cancel_delivery(uuid, text, uuid, text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.batch_cancel_deliveries(
  p_delivery_ids uuid[],
  p_cancel_reason text DEFAULT 'Batch cancelled'::text,
  p_performed_by uuid DEFAULT NULL::uuid,
  p_idempotency_key text DEFAULT NULL::text
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_fingerprint text;
  v_replay jsonb;
  v_result integer;
BEGIN
  IF p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED: batch_cancel_deliveries requires p_idempotency_key' USING ERRCODE = '22023';
  END IF;
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF p_performed_by IS NOT NULL AND p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH';
  END IF;
  -- The body treats the ids as a set (WHERE id = ANY), so the fingerprint does too.
  v_fingerprint := public._replay_fingerprint_20261015(jsonb_build_object(
    'actor_id', v_actor,
    'delivery_ids', to_jsonb(ARRAY(SELECT DISTINCT u.id FROM unnest(p_delivery_ids) AS u(id) ORDER BY u.id)),
    'cancel_reason', p_cancel_reason
  ));
  v_replay := public.check_idempotency_intent(p_idempotency_key, 'batch_cancel_deliveries', v_actor, v_fingerprint);
  IF v_replay IS NOT NULL AND jsonb_typeof(v_replay -> 'result') IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'IDEMPOTENCY_RESULT_INVALID';
  END IF;
  -- 20270501090000 (Mason, 2026-12-22): the key lock above may have waited. Read the caller again and hold their profile row until commit.
  PERFORM 1 FROM public.profiles WHERE id = v_actor AND is_active = true AND role IN ('admin', 'sales_rep') FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Not authorized';
  END IF;
  -- A sales rep cancels only deliveries on their own order, or on one that names no rep. Checked for the whole request
  -- before anything is cancelled, and only what was checked is cancelled. An exact repeat of a finished request writes nothing and gets its saved answer here.
  IF v_replay IS NOT NULL THEN
    RETURN (v_replay -> 'result' ->> 'count')::integer;
  END IF;
  p_delivery_ids := public._guard_rep_cancel_20270501(p_delivery_ids, v_actor);
  v_result := public._batch_cancel_deliveries_replay_impl_20261015(p_delivery_ids, p_cancel_reason, p_performed_by, p_idempotency_key);
  IF v_replay IS NULL THEN
    PERFORM public._bind_replay_receipt_20261015(p_idempotency_key, 'batch_cancel_deliveries', v_fingerprint);
  END IF;
  RETURN v_result;
END;
$function$;

-- caller-analysis: batch_cancel_deliveries :: called by src/pages/Deliveries.tsx (signed-in staff, authenticated); grants restated as they are
REVOKE ALL ON FUNCTION public.batch_cancel_deliveries(uuid[], text, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.batch_cancel_deliveries(uuid[], text, uuid, text) TO authenticated, service_role;

DO $postflight$
DECLARE
  v_fn record;
  v_oid oid;
BEGIN
  FOR v_fn IN SELECT * FROM (VALUES
      ('public.edit_delivery(uuid,uuid,date,text,text,text,uuid,text,text,jsonb,uuid,text,boolean,uuid,text[],timestamptz)', '89964a237666d2f3972195e842fd578b'),
      ('public.reassign_delivery(uuid,uuid,uuid,text)', '771fda9e6546d9c5efcc89d295ff4c6b'),
      ('public.cancel_delivery(uuid,text,uuid,text)', '0edc5d47981dff1a84a076f51abfaa78'),
      ('public.batch_cancel_deliveries(uuid[],text,uuid,text)', '2f162cb8a0c9ae314b512f3692178e87')) f(signature, body_md5)
  LOOP
    v_oid := to_regprocedure(v_fn.signature);
    IF v_oid IS NULL OR (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = split_part(split_part(v_fn.signature, '(', 1), '.', 2)) <> 1
       OR (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc WHERE oid = v_oid) IS DISTINCT FROM v_fn.body_md5
       OR NOT (SELECT prosecdef FROM pg_proc WHERE oid = v_oid)
       OR (SELECT proconfig FROM pg_proc WHERE oid = v_oid) IS DISTINCT FROM ARRAY['search_path=public, pg_temp']::text[]
       OR (SELECT array_agg(g.who ORDER BY g.who) FROM (
             SELECT DISTINCT CASE WHEN a.grantee = p.proowner THEN 'owner' WHEN a.grantee = 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END AS who
               FROM pg_proc p, aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a
              WHERE p.oid = v_oid AND a.privilege_type = 'EXECUTE') g) IS DISTINCT FROM ARRAY['authenticated', 'owner', 'service_role']::text[] THEN
      RAISE EXCEPTION 'DELIVERY_ORDERS_REP_POSTFLIGHT: % is not the reviewed function (missing, changed, or different grants)', v_fn.signature;
    END IF;
  END LOOP;
  IF (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef
         AND p.proconfig IS NOT DISTINCT FROM ARRAY['search_path=public, pg_temp']::text[]
         AND ((p.proname = '_delivery_of_other_rep_20270501' AND md5(replace(p.prosrc, chr(13), '')) = '784caceaff2e846f6ed951b2aeb0ebeb')
           OR (p.proname = '_guard_rep_edit_20270501' AND md5(replace(p.prosrc, chr(13), '')) = '48ab60e79a5e1344a403be9b7032f49d')
           OR (p.proname = '_guard_rep_cancel_20270501' AND md5(replace(p.prosrc, chr(13), '')) = 'a732ccabdaf03ab963000e333cbef6fa'))
         AND p.proowner = (SELECT proowner FROM pg_proc WHERE oid = to_regprocedure('public.cancel_delivery(uuid,text,uuid,text)'))
         AND NOT EXISTS (SELECT 1 FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a WHERE a.grantee <> p.proowner)) <> 3 THEN
    RAISE EXCEPTION 'DELIVERY_ORDERS_REP_POSTFLIGHT: an internal helper is not the reviewed one, or others can run it';
  END IF;
END;
$postflight$;
