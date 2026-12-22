-- Written 2026-12-03, restamped 2026-12-21. STATUS: NOT APPLIED (local candidate). Apply status is tracked only in
-- docs/reference/migrations.d/20270429220200_edit_delivery_save_keeps_what_it_should.md.
--
-- WHY (issues #2921, #2922, #2923; one screen, one function):
--   1. Saving a scheduled delivery re-creates every line without its tote number or per-line note, so changing only the
--      date erased both (tote numbers are also copied to invoice lines at completion).
--   2. Picking "Use farm address" (or emptying the time, window or notes) sent nothing, and the body keeps what it is not
--      given, so the old value stayed while the screen said saved.
--   3. A form opened earlier could save its whole line list over a newer save and silently restore an older load.
--
-- WHAT: public.edit_delivery gains two last arguments, both DEFAULT NULL:
--   p_clear_fields text[]              fields to empty: any of 'address', 'time', 'window', 'notes'. Anything else is
--                                      refused (CLEAR_FIELDS_INVALID); clearing a field the same request sets is refused
--                                      (CLEAR_FIELDS_CONFLICT).
--   p_expected_updated_at timestamptz  the delivery's updated_at when the form opened. Under the delivery row lock, a
--                                      different current value refuses the whole save (DELIVERY_CHANGED, 22023: a retry cannot help).
--   Access: an active sales rep whose Deliveries page is off is refused on every edit (PAGE_ACCESS_DENIED, 42501), not only
--   on unassigning a driver (Mason, 2026-12-21). Admins are never limited by it. Checked again under the delivery lock.
--   The same rule goes on batch_reschedule_deliveries and reassign_delivery (office callers). Direct updates of a delivery row
--   are switched off for signed-in users (REVOKE UPDATE), as they already are for delivery_items (20270126110000).
--   A deleted delivery is refused ('Delivery not found') on every edit, not only on unassigning a driver; a reschedule of
--   several skips it, as it skips any delivery it cannot move.
--   Lines: when the line list is re-created, a line keeps its tote number and note when exactly one old and one new line
--   share order item and product (quantity may change); otherwise they stay empty, never guessed.
--   The replay fingerprint gains the two new values only when set. A request without them saves as before.
--   A new argument list means a new signature: the 14-argument wrapper is dropped and the 16-argument one created in the
--   same transaction, with the same grants (authenticated and service_role).
--
-- NOT CHANGED: _edit_delivery_replay_impl_20261015 (pinned), and every function, table, row, policy and grant not named
--   above. Creating, cancelling, voiding and completing a delivery keep their rules (issues #3637, #3652).
--
-- ROLLBACK (its own reviewed migration): drop the 16-argument wrapper and re-create the 14-argument one from
--   20270226163000_edit_delivery_expected_driver.sql (body md5 985edb5684b67e1a4b7b03e36d700770), same grants.
--   Roll back a screen sending the new arguments first. For the page rule: re-create batch_reschedule_deliveries from
--   20261110160000 and reassign_delivery from 20270204120000, and GRANT UPDATE ON public.deliveries TO authenticated.
--
-- idempotency-body-check: exempt -- the wrapper checks the key (check_idempotency_intent) and the impl records it;
--   the wrapper only rewrites the stored result and binds the receipt, as the 20270226163000 wrapper did.
--
-- ORDERING: after 20270226163000. Not re-runnable (preflight refuses). Postflight pins the new body md5 2b147a27b39a426b696af42b45cdd9d7.

SET LOCAL lock_timeout = '5s';

DO $preflight$
BEGIN
  IF (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'edit_delivery') <> 1
     OR (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p
          WHERE p.oid = to_regprocedure('public.edit_delivery(uuid,uuid,date,text,text,text,uuid,text,text,jsonb,uuid,text,boolean,uuid)'))
        IS DISTINCT FROM '985edb5684b67e1a4b7b03e36d700770'
     OR (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p
          WHERE p.oid = to_regprocedure('public._edit_delivery_replay_impl_20261015(uuid,uuid,date,text,text,text,uuid,text,text,jsonb,uuid,text)'))
        IS DISTINCT FROM '942011a2bf15b83269e74830fa057377' THEN
    RAISE EXCEPTION 'EDIT_DELIVERY_SAVE_KEEPS_PREFLIGHT: edit_delivery or its body is not the reviewed one (missing, drifted or already replaced)';
  END IF;
  -- The new signature re-grants the reviewed access; refuse if live access drifted rather than silently reset it:
  -- EXECUTE for exactly the owner, authenticated and service_role (checked again by this preflight at apply time).
  IF (SELECT array_agg(g.who ORDER BY g.who) FROM (
          SELECT DISTINCT CASE WHEN a.grantee = p.proowner THEN 'owner' WHEN a.grantee = 0 THEN 'PUBLIC'
                               ELSE a.grantee::regrole::text END AS who
            FROM pg_proc p, aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a
           WHERE p.oid = 'public.edit_delivery(uuid,uuid,date,text,text,text,uuid,text,text,jsonb,uuid,text,boolean,uuid)'::regprocedure
             AND a.privilege_type = 'EXECUTE') g)
     IS DISTINCT FROM ARRAY['authenticated', 'owner', 'service_role']::text[] THEN
    RAISE EXCEPTION 'EDIT_DELIVERY_SAVE_KEEPS_PREFLIGHT: edit_delivery grants are not the reviewed ones (authenticated and service_role only)';
  END IF;
  -- The two sibling functions are re-emitted from their live text; refuse if any has drifted.
  IF (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname IN ('batch_reschedule_deliveries', 'reassign_delivery')) <> 2
     OR (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc WHERE oid = to_regprocedure('public.batch_reschedule_deliveries(uuid[],date,uuid,text)'))
        IS DISTINCT FROM 'ff1263bceafae5253c1c4c207f14919d'
     OR (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc WHERE oid = to_regprocedure('public.reassign_delivery(uuid,uuid,uuid,text)'))
        IS DISTINCT FROM '7260468bee1923ee15702a3a609bd7c2' THEN
    RAISE EXCEPTION 'EDIT_DELIVERY_SAVE_KEEPS_PREFLIGHT: batch_reschedule_deliveries or reassign_delivery is not the reviewed one';
  END IF;
END;
$preflight$;

DROP FUNCTION public.edit_delivery(uuid, uuid, date, text, text, text, uuid, text, text, jsonb, uuid, text, boolean, uuid);

CREATE FUNCTION public.edit_delivery(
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
  IF v_replay IS NULL THEN
    IF EXISTS (SELECT 1 FROM public.deliveries WHERE id = p_delivery_id AND deleted_at IS NOT NULL) THEN
      RAISE EXCEPTION 'Delivery not found' USING ERRCODE = 'P0002';
    END IF;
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

-- caller-analysis: edit_delivery :: only caller is src/pages/DeliveryDetail.tsx (signed-in staff, authenticated); authenticated and service_role keep EXECUTE, only PUBLIC and anon are revoked, as on the old signature
REVOKE ALL ON FUNCTION public.edit_delivery(uuid, uuid, date, text, text, text, uuid, text, text, jsonb, uuid, text, boolean, uuid, text[], timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.edit_delivery(uuid, uuid, date, text, text, text, uuid, text, text, jsonb, uuid, text, boolean, uuid, text[], timestamptz) TO authenticated, service_role;

-- ---------------------------------------------------------------------------------------------------------------------
-- The same rule on the other ways to edit a delivery: reschedule, change driver, and direct row updates. Bodies are the
-- live ones (20261110160000 and 20270204120000) with only the lines marked 20270429220200 added. Drivers taking an open
-- delivery are unchanged: that path already checks their Deliveries page.
CREATE OR REPLACE FUNCTION public.batch_reschedule_deliveries(
  p_delivery_ids uuid[],
  p_new_date date,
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
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED: batch_reschedule_deliveries requires p_idempotency_key' USING ERRCODE = '22023';
  END IF;
  -- The body's first steps, in its order and with its messages.
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF p_performed_by IS NOT NULL AND p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = v_actor AND is_active = true AND role IN ('admin', 'sales_rep')
  ) THEN
    RAISE EXCEPTION 'Not authorized to reschedule deliveries';
  END IF;
  -- 20270429220200 (Mason, 2026-12-21): moving a delivery is an edit, so a sales rep needs the Deliveries page.
  IF EXISTS (SELECT 1 FROM public.profiles WHERE id = v_actor AND role = 'sales_rep' AND 'deliveries' = ANY (denied_pages)) THEN
    RAISE EXCEPTION 'PAGE_ACCESS_DENIED: deliveries' USING ERRCODE = '42501';
  END IF;
  -- The set of deliveries, sorted and without repeats: a screen that re-lists them in another order
  -- is the same request.
  v_fingerprint := public._replay_fingerprint_20261015(jsonb_build_object(
    'actor_id', v_actor,
    'delivery_ids', (SELECT jsonb_agg(d ORDER BY d) FROM (SELECT DISTINCT unnest(p_delivery_ids) AS d) s),
    'new_date', p_new_date));
  v_replay := public.check_idempotency_intent(p_idempotency_key, 'batch_reschedule_deliveries', v_actor, v_fingerprint);
  IF v_replay IS NOT NULL AND jsonb_typeof(v_replay -> 'result') IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'IDEMPOTENCY_RESULT_INVALID';
  END IF;
  -- 20270429220200: the key lock above may have waited. Read the caller again and hold their profile row until commit, so
  -- an access change made meanwhile is seen and a later one waits (as reassign_delivery does).
  PERFORM 1 FROM public.profiles WHERE id = v_actor AND is_active = true AND role IN ('admin', 'sales_rep') FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Not authorized to reschedule deliveries';
  END IF;
  IF EXISTS (SELECT 1 FROM public.profiles WHERE id = v_actor AND role = 'sales_rep' AND 'deliveries' = ANY (denied_pages)) THEN
    RAISE EXCEPTION 'PAGE_ACCESS_DENIED: deliveries' USING ERRCODE = '42501';
  END IF;
  -- 20270429220200: a deleted delivery is never edited. Lock the named rows in the order given, as the body does, and pass
  -- on only those that still exist; the body already skips a delivery it cannot find.
  IF v_replay IS NULL AND p_delivery_ids IS NOT NULL THEN
    p_delivery_ids := ARRAY(
      SELECT d.id FROM unnest(p_delivery_ids) WITH ORDINALITY AS u(id, ord) JOIN public.deliveries d ON d.id = u.id
       WHERE d.deleted_at IS NULL ORDER BY u.ord FOR UPDATE OF d);
  END IF;
  v_result := public._batch_reschedule_deliveries_replay_impl_20261015(p_delivery_ids, p_new_date, p_performed_by, p_idempotency_key);
  IF v_replay IS NULL THEN
    PERFORM public._bind_replay_receipt_20261015(p_idempotency_key, 'batch_reschedule_deliveries', v_fingerprint);
  END IF;
  RETURN v_result;
END;
$function$;

-- caller-analysis: batch_reschedule_deliveries :: only caller is src/pages/Deliveries.tsx (signed-in staff, authenticated); grants restated as they are live
REVOKE ALL ON FUNCTION public.batch_reschedule_deliveries(uuid[], date, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.batch_reschedule_deliveries(uuid[], date, uuid, text) TO authenticated, service_role;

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

-- caller-analysis: reassign_delivery :: callers are src/pages/Deliveries.tsx and src/pages/DeliveryDetail.tsx (signed-in staff and drivers, authenticated); grants restated as they are live
REVOKE ALL ON FUNCTION public.reassign_delivery(uuid, uuid, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reassign_delivery(uuid, uuid, uuid, text) TO authenticated, service_role;

-- Direct updates of a delivery row: no screen, Edge Function or SECURITY INVOKER function makes one, and one would skip every
-- rule above and the updated_at an open form is checked against. Signed-in users lose the grant, as delivery_items did in
-- 20270126110000; the functions run as their owner. Creating a delivery is not an edit and keeps its rule (#3637).
REVOKE UPDATE ON public.deliveries FROM authenticated, anon, PUBLIC;
DO $column_grants$
DECLARE
  v_cols text;
BEGIN
  SELECT string_agg(quote_ident(attname), ', ' ORDER BY attnum) INTO v_cols
    FROM pg_attribute WHERE attrelid = 'public.deliveries'::regclass AND attnum > 0 AND NOT attisdropped;
  EXECUTE format('REVOKE UPDATE (%s) ON public.deliveries FROM authenticated, anon, PUBLIC', v_cols);
END;
$column_grants$;

DO $postflight$
DECLARE
  v_oid oid := to_regprocedure('public.edit_delivery(uuid,uuid,date,text,text,text,uuid,text,text,jsonb,uuid,text,boolean,uuid,text[],timestamptz)');
BEGIN
  IF v_oid IS NULL
     OR (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'edit_delivery') <> 1
     OR (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc WHERE oid = v_oid) IS DISTINCT FROM '2b147a27b39a426b696af42b45cdd9d7'
     OR NOT (SELECT prosecdef FROM pg_proc WHERE oid = v_oid)
     OR (SELECT proconfig FROM pg_proc WHERE oid = v_oid) IS DISTINCT FROM ARRAY['search_path=public, pg_temp']::text[] THEN
    RAISE EXCEPTION 'EDIT_DELIVERY_SAVE_KEEPS_POSTFLIGHT: edit_delivery is not one reviewed SECURITY DEFINER signature';
  END IF;
  IF (SELECT array_agg(g.who ORDER BY g.who) FROM (
          SELECT DISTINCT CASE WHEN a.grantee = p.proowner THEN 'owner' WHEN a.grantee = 0 THEN 'PUBLIC'
                               ELSE a.grantee::regrole::text END AS who
            FROM pg_proc p, aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a
           WHERE p.oid = v_oid AND a.privilege_type = 'EXECUTE') g)
     IS DISTINCT FROM ARRAY['authenticated', 'owner', 'service_role']::text[] THEN
    RAISE EXCEPTION 'EDIT_DELIVERY_SAVE_KEEPS_POSTFLIGHT: edit_delivery grants are not authenticated and service_role only';
  END IF;
  IF (SELECT count(*) FROM pg_proc p
       WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef
         AND p.proconfig IS NOT DISTINCT FROM ARRAY['search_path=public, pg_temp']::text[]
         AND ((p.proname = 'batch_reschedule_deliveries' AND md5(replace(p.prosrc, chr(13), '')) = '4237896e9901f06dac2b8bc1d7ce9139')
           OR (p.proname = 'reassign_delivery' AND md5(replace(p.prosrc, chr(13), '')) = '5e36e69963b7af8d2190b40d86ed011e'))
         AND has_function_privilege('authenticated', p.oid, 'EXECUTE')
         AND has_function_privilege('service_role', p.oid, 'EXECUTE')
         AND NOT has_function_privilege('anon', p.oid, 'EXECUTE')) <> 2 THEN
    RAISE EXCEPTION 'EDIT_DELIVERY_SAVE_KEEPS_POSTFLIGHT: batch_reschedule_deliveries or reassign_delivery is not the reviewed one';
  END IF;
  IF has_any_column_privilege('authenticated', 'public.deliveries', 'UPDATE') OR has_any_column_privilege('anon', 'public.deliveries', 'UPDATE')
     OR NOT has_table_privilege('service_role', 'public.deliveries', 'UPDATE') THEN
    RAISE EXCEPTION 'EDIT_DELIVERY_SAVE_KEEPS_POSTFLIGHT: signed-in users can still update deliveries directly, or service_role cannot';
  END IF;
END;
$postflight$;
