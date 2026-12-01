-- Written 2026-12-01. STATUS: NOT APPLIED (staging candidate). Apply status is tracked only in
-- docs/reference/migrations.d/20270412130000_order_create_takes_rep.md. Re-read the live ledger before applying.
--
-- WHY: New Order set the sale's rep in a second call (set_order_salesman) after the create. A reload, or an invoice
-- drafted on the new sale in between, lost the pick or blocked it (Sol HIGH on the order rep screens, 1 Dec), and
-- Office could not set a rep at all (set_order_salesman is admin-only; M8 Q5). Taha, 1 Dec: option A, the create
-- takes the rep and saves it with the sale in the same transaction.
-- actor-binding-check: exempt -- the actor checks are unchanged: p_performed_by must still equal auth.uid() (ACTOR_MISMATCH),
-- and the new rep check reads auth.uid() itself.
-- idempotency-body-check: exempt -- p_idempotency_key is unchanged (required, intent-bound receipt); the rep joins the request
-- fingerprint only when one is sent, so a retry of an older save still matches.
-- caller-analysis: create_direct_order :: NewOrder.tsx calls with named arguments; p_salesman_id DEFAULT NULL keeps today's behaviour for every other caller
-- caller-analysis: create_rush_order :: NewOrder.tsx (price later) calls with named arguments; the default keeps today's behaviour
-- caller-analysis: create_direct_order_with_credit_notice :: re-created with p_salesman_id DEFAULT NULL, passed to create_direct_order;
-- New Order's direct save uses it after #2790 (named arguments), every other caller keeps today's behaviour
--
-- WHAT:
-- 1. create_direct_order and create_rush_order are re-created from their latest bodies (20270409140000 and
--    20261016140000) with one more argument, p_salesman_id uuid DEFAULT NULL: same owner, grants, SECURITY DEFINER and
--    search_path, one overload each. Nothing else in either body changes.
-- 2. Before anything is written (after the replay lookup, so a replay returns the sale already made),
--    _order_create_rep_check_20270412 checks the rep: named by an admin or Office (any rep) or by a sales rep (only
--    themselves), else SALESMAN_SCOPE_DENIED; then an active sales rep (ORDER_REP_NOT_A_REP), whose profile is held
--    FOR SHARE until the sale commits. NULL is today's rule (z_orders_fill_salesman_20270125: a rep's own sale is
--    theirs; anyone else's stays blank).
-- 3. After the create, in the same transaction, _order_create_set_rep_20270412 sets the rep on the new sale and logs it
--    in financial_audit_log ('Sales rep set on New Order'), as set_order_salesman logs its changes. A replay (same key)
--    returns the first call's sale and changes nothing.
-- 4. The rep joins the request fingerprint only when sent: the same key with a different rep is a different request
--    (IDEMPOTENCY_INTENT_MISMATCH), and a retry of a save made before this file still matches.
-- 5. create_direct_order_with_credit_notice (New Order's direct save after #2790) is re-created from its latest body
--    (20270409140000) with the same p_salesman_id uuid DEFAULT NULL, passed through as create_direct_order's 10th
--    argument (Taha, 1 Dec). Same owner, grants (authenticated only), SECURITY DEFINER, search_path and comment; one
--    overload. Nothing else in its body changes.
-- NOT CHANGED: set_order_salesman (admin-only, pinned before and after), the guards, the fill trigger, every inner
-- implementation, bulk import, quick delivery, quote convert.
--
-- ROLLBACK: scripts/smoke/order-create-takes-rep-reverse.sql re-creates the three old functions with their old bodies
-- and grants and drops the two helpers (roll back the screen that sends p_salesman_id first), proven by
-- scripts/smoke/prove-order-create-takes-rep-real-schema.mjs.

SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE order_create_takes_rep_tx ON COMMIT DROP AS
SELECT pg_current_xact_id()::text AS transaction_id;

DO $preflight$
BEGIN
  -- Two checks: in autocommit the temp table is already gone, and a query naming it would fail before the message.
  IF to_regclass('pg_temp.order_create_takes_rep_tx') IS NULL THEN
    RAISE EXCEPTION 'ORDER_CREATE_REP_NOT_IN_TRANSACTION: apply this file as one transaction';
  END IF;
  IF (SELECT transaction_id FROM pg_temp.order_create_takes_rep_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'ORDER_CREATE_REP_NOT_IN_TRANSACTION: apply this file as one transaction';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM (VALUES
      ('public.create_direct_order(uuid,date,text,text,jsonb,uuid,text,text,text)', '17b893b20a3c90c931e6d13a358338da'),
      ('public.create_rush_order(uuid,jsonb,text,text,uuid,text)', '8cea53b8f0a37e6f1a4aa3092007dad9'),
      ('public.create_direct_order_with_credit_notice(uuid,date,text,text,jsonb,uuid,text,text,text)', 'c157da324c16dd8ab9555fd72145a1ee'),
      ('public.set_order_salesman(uuid,uuid,bigint,text)', 'e3e779eb6d262640f30b7e3bd00f2ede')
    ) AS expected(signature, body_hash)
    LEFT JOIN pg_catalog.pg_proc AS p ON p.oid = to_regprocedure(expected.signature)
    WHERE md5(replace(p.prosrc, chr(13), '')) IS DISTINCT FROM expected.body_hash
      OR p.proowner IS DISTINCT FROM 'postgres'::regrole
  ) THEN
    RAISE EXCEPTION 'ORDER_CREATE_REP_PREFLIGHT: a function this file replaces is not the reviewed body, or this file already ran';
  END IF;
  IF (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace
        AND proname IN ('create_direct_order', 'create_rush_order', 'create_direct_order_with_credit_notice')) <> 3
     OR to_regprocedure('public._order_create_rep_check_20270412(uuid)') IS NOT NULL
     OR to_regprocedure('public._order_create_set_rep_20270412(uuid,uuid)') IS NOT NULL THEN
    RAISE EXCEPTION 'ORDER_CREATE_REP_PREFLIGHT: expected exactly one overload of each function and no helper yet';
  END IF;
  IF (SELECT string_agg(p.oid::regprocedure::text || '=' || coalesce(p.proacl::text, ''), '|' ORDER BY p.proname)
        FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
         AND p.proname IN ('create_direct_order', 'create_rush_order', 'create_direct_order_with_credit_notice'))
     IS DISTINCT FROM
       'create_direct_order(uuid,date,text,text,jsonb,uuid,text,text,text)={postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}'
       || '|create_direct_order_with_credit_notice(uuid,date,text,text,jsonb,uuid,text,text,text)={postgres=X/postgres,authenticated=X/postgres}'
       || '|create_rush_order(uuid,jsonb,text,text,uuid,text)={postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}' THEN
    RAISE EXCEPTION 'ORDER_CREATE_REP_PREFLIGHT: the grants are not the reviewed ones';
  END IF;
  IF to_regprocedure('public.is_office()') IS NULL OR to_regprocedure('public.is_sales_rep()') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'z_orders_fill_salesman_20270125' AND tgrelid = 'public.orders'::regclass
                     AND tgenabled IN ('O', 'A'))
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'orders_guard_rep_salesman_20261015' AND tgrelid = 'public.orders'::regclass
                     AND tgenabled IN ('O', 'A')) THEN
    RAISE EXCEPTION 'ORDER_CREATE_REP_PREFLIGHT: the Office role (M8) or the rep triggers (#2771) are missing or disabled';
  END IF;
END;
$preflight$;

-- 1. The rep checks --------------------------------------------------------------------------------------------------
CREATE FUNCTION public._order_create_rep_check_20270412(p_salesman_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF p_salesman_id IS NULL THEN
    RETURN;
  END IF;
  -- Who may name a rep comes first, so a refusal says nothing about the person named (Sol r1 LOW). Admin and Office
  -- pick any active rep (Taha 18 Nov Q2; M8 Q5, 30 Nov); a sales rep names only themselves (Mason's own-name rule,
  -- as orders_guard_rep_salesman_20261015); nobody else names a rep.
  IF NOT (public.is_admin() IS TRUE OR public.is_office() IS TRUE
          OR (public.is_sales_rep() IS TRUE AND p_salesman_id = (SELECT auth.uid()))) THEN
    RAISE EXCEPTION 'SALESMAN_SCOPE_DENIED' USING ERRCODE = '42501';
  END IF;
  -- FOR SHARE holds the rep's profile until the sale commits, so the rep can't be deactivated in between (Sol r1 MED).
  PERFORM 1 FROM public.profiles WHERE id = p_salesman_id AND role = 'sales_rep' AND is_active FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'ORDER_REP_NOT_A_REP: pick an active sales rep, or no rep' USING ERRCODE = '22023';
  END IF;
END
$function$;
ALTER FUNCTION public._order_create_rep_check_20270412(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public._order_create_rep_check_20270412(uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public._order_create_set_rep_20270412(p_order_id uuid, p_salesman_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_old uuid;
BEGIN
  IF p_salesman_id IS NULL THEN
    RETURN;
  END IF;
  SELECT salesman_id INTO v_old FROM public.orders WHERE id = p_order_id AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'ORDER_REP_NOT_FOUND: that sale doesn''t exist' USING ERRCODE = 'P0002';
  END IF;
  -- A sales rep's own sale already carries them (z_orders_fill_salesman_20270125): nothing to change or log.
  IF v_old IS NOT DISTINCT FROM p_salesman_id THEN
    RETURN;
  END IF;
  UPDATE public.orders SET salesman_id = p_salesman_id, updated_at = now() WHERE id = p_order_id;
  INSERT INTO public.financial_audit_log (operation_type, entity_type, entity_id, actor_user_id, actor_role, old_values,
                                         new_values, total_impact_cents, description)
  VALUES ('order_updated', 'order', p_order_id, (SELECT auth.uid()), (SELECT role FROM public.profiles WHERE id = (SELECT auth.uid())),
          jsonb_build_object('salesman_id', v_old), jsonb_build_object('salesman_id', p_salesman_id), 0,
          'Sales rep set on New Order');
END
$function$;
ALTER FUNCTION public._order_create_set_rep_20270412(uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public._order_create_set_rep_20270412(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;

-- 2. The two creators, with p_salesman_id --------------------------------------------------------------------------
DROP FUNCTION public.create_direct_order(uuid, date, text, text, jsonb, uuid, text, text, text);
DROP FUNCTION public.create_rush_order(uuid, jsonb, text, text, uuid, text);

CREATE FUNCTION public.create_direct_order(
  p_customer_id uuid,
  p_order_date date,
  p_order_name text DEFAULT NULL::text,
  p_notes text DEFAULT NULL::text,
  p_items jsonb DEFAULT '[]'::jsonb,
  p_performed_by uuid DEFAULT NULL::uuid,
  p_idempotency_key text DEFAULT NULL::text,
  p_customer_po_number text DEFAULT NULL::text,
  p_below_cost_reason text DEFAULT NULL::text,
  p_salesman_id uuid DEFAULT NULL::uuid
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
  v_notes text;
BEGIN
  IF p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED: create_direct_order requires p_idempotency_key' USING ERRCODE = '22023';
  END IF;
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF p_performed_by IS NOT NULL AND p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH';
  END IF;
  -- p_items is fingerprinted as sent: a reordered line list is a different request. p_notes is too (an older screen
  -- carries the approval there). p_below_cost_reason is transport metadata, not a different order (#2742).
  v_fingerprint := public._replay_fingerprint_20261015(jsonb_build_object(
    'actor_id', v_actor,
    'customer_id', p_customer_id,
    'order_date', p_order_date,
    'order_name', p_order_name,
    'notes', p_notes,
    'items', p_items,
    'customer_po_number', p_customer_po_number
  ) || CASE WHEN p_salesman_id IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('salesman_id', p_salesman_id) END);
  -- The rep is part of the request only when one is sent, so a retry of a save made before 20270412130000 still matches.
  v_replay := public.check_idempotency_intent(p_idempotency_key, 'create_direct_order', v_actor, v_fingerprint);
  IF v_replay IS NOT NULL AND jsonb_typeof(v_replay -> 'result') IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'IDEMPOTENCY_RESULT_INVALID';
  END IF;
  -- The sale's rep, chosen on New Order (20270412130000): an active sales rep, named by an admin or Office (any rep)
  -- or a sales rep (only themselves), checked before anything is written. NULL keeps today's rule (a rep's own sale
  -- is theirs; anyone else's stays blank). A replay is not checked again: it returns the sale already made, even if
  -- the rep has left since (Sol r1 HIGH).
  IF v_replay IS NULL THEN
    PERFORM public._order_create_rep_check_20270412(p_salesman_id);
  END IF;
  -- The 20260812115237 wrapper's steps, with the reason from p_below_cost_reason when one is sent (#2742).
  PERFORM public._begin_below_cost_money_write('create_direct_order', p_performed_by,
    CASE WHEN p_below_cost_reason ~ '[^[:space:]]'
      THEN jsonb_build_object('below_cost_reason', p_below_cost_reason)
      ELSE to_jsonb(p_notes) END);
  PERFORM public.check_idempotency(p_idempotency_key, 'create_direct_order');
  -- #2742: the notes are saved where sales reps read them, so an approval line (an older screen's reason and any
  -- [shown:] marker) is read as the reason above but never saved. Notes without one are saved exactly as sent.
  v_notes := CASE WHEN p_notes ~ '(^|[\r\n])[[:blank:]]*Below-cost approved:'
    THEN NULLIF(btrim(regexp_replace(p_notes, '(^|\r\n|\r|\n)[[:blank:]]*Below-cost approved:[^\r\n]*', '', 'g'), E' \t\r\n'), '')
    ELSE p_notes END;
  v_result := public._create_direct_order_below_cost_impl_20260810(
    p_customer_id, p_order_date, p_order_name, v_notes, p_items,
    p_performed_by, p_idempotency_key, p_customer_po_number
  );
  -- The rep goes on the new sale in this same transaction, so the sale is never saved without it. A replay returns the
  -- first call's sale untouched: its rep was set then, and may since have been changed by set_order_salesman.
  IF v_replay IS NULL THEN
    PERFORM public._order_create_set_rep_20270412((v_result ->> 'order_id')::uuid, p_salesman_id);
  END IF;
  IF v_replay IS NULL THEN
    PERFORM public._bind_replay_receipt_20261015(p_idempotency_key, 'create_direct_order', v_fingerprint);
  END IF;
  RETURN v_result;
END;
$function$;

CREATE FUNCTION public.create_rush_order(
  p_customer_id uuid,
  p_items jsonb DEFAULT '[]'::jsonb,
  p_notes text DEFAULT NULL::text,
  p_customer_po_number text DEFAULT NULL::text,
  p_performed_by uuid DEFAULT NULL::uuid,
  p_idempotency_key text DEFAULT NULL::text,
  p_salesman_id uuid DEFAULT NULL::uuid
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
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED: create_rush_order requires p_idempotency_key' USING ERRCODE = '22023';
  END IF;
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF p_performed_by IS NOT NULL AND p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH';
  END IF;
  -- p_items is fingerprinted as sent (it also carries any below-cost approval reason).
  v_fingerprint := public._replay_fingerprint_20261015(jsonb_build_object(
    'actor_id', v_actor,
    'customer_id', p_customer_id,
    'items', p_items,
    'notes', p_notes,
    'customer_po_number', p_customer_po_number
  ) || CASE WHEN p_salesman_id IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('salesman_id', p_salesman_id) END);
  -- The rep is part of the request only when one is sent, so a retry of a save made before 20270412130000 still matches.
  v_replay := public.check_idempotency_intent(p_idempotency_key, 'create_rush_order', v_actor, v_fingerprint);
  IF v_replay IS NOT NULL AND jsonb_typeof(v_replay -> 'result') IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'IDEMPOTENCY_RESULT_INVALID';
  END IF;
  -- The sale's rep, chosen on New Order (20270412130000): an active sales rep, named by an admin or Office (any rep)
  -- or a sales rep (only themselves), checked before anything is written. NULL keeps today's rule (a rep's own sale
  -- is theirs; anyone else's stays blank). A replay is not checked again: it returns the sale already made, even if
  -- the rep has left since (Sol r1 HIGH).
  IF v_replay IS NULL THEN
    PERFORM public._order_create_rep_check_20270412(p_salesman_id);
  END IF;
  v_result := public._create_rush_order_replay_impl_20261015(p_customer_id, p_items, p_notes, p_customer_po_number, p_performed_by, p_idempotency_key);
  -- The rep goes on the new sale in this same transaction, so the sale is never saved without it. A replay returns the
  -- first call's sale untouched: its rep was set then, and may since have been changed by set_order_salesman.
  IF v_replay IS NULL THEN
    PERFORM public._order_create_set_rep_20270412((v_result ->> 'order_id')::uuid, p_salesman_id);
  END IF;
  IF v_replay IS NULL THEN
    PERFORM public._bind_replay_receipt_20261015(p_idempotency_key, 'create_rush_order', v_fingerprint);
  END IF;
  RETURN v_result;
END;
$function$;

ALTER FUNCTION public.create_direct_order(uuid, date, text, text, jsonb, uuid, text, text, text, uuid) OWNER TO postgres;
ALTER FUNCTION public.create_rush_order(uuid, jsonb, text, text, uuid, text, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.create_direct_order(uuid, date, text, text, jsonb, uuid, text, text, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_direct_order(uuid, date, text, text, jsonb, uuid, text, text, text, uuid) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.create_rush_order(uuid, jsonb, text, text, uuid, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_rush_order(uuid, jsonb, text, text, uuid, text, uuid) TO authenticated, service_role;

-- 3. New Order's direct save with its credit notice (#2790), with p_salesman_id -------------------------------------
DROP FUNCTION public.create_direct_order_with_credit_notice(uuid, date, text, text, jsonb, uuid, text, text, text);

CREATE FUNCTION public.create_direct_order_with_credit_notice(
  p_customer_id uuid,
  p_order_date date,
  p_order_name text DEFAULT NULL,
  p_notes text DEFAULT NULL,
  p_items jsonb DEFAULT '[]'::jsonb,
  p_performed_by uuid DEFAULT NULL,
  p_idempotency_key text DEFAULT NULL,
  p_customer_po_number text DEFAULT NULL,
  p_below_cost_reason text DEFAULT NULL,
  p_salesman_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_has_receipt boolean;
  v_result jsonb;
BEGIN
  IF p_idempotency_key IS NULL OR p_idempotency_key !~ '[^[:space:]]' THEN
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED: create_direct_order requires p_idempotency_key' USING ERRCODE = '22023';
  END IF;

  -- Share the canonical save lock so a legacy save cannot race into this workflow.
  PERFORM pg_advisory_xact_lock(hashtextextended('crx:idempotency:' || p_idempotency_key, 0));
  SELECT EXISTS (
    SELECT 1 FROM public.idempotency_keys
    WHERE idempotency_key = p_idempotency_key AND operation = 'create_direct_order'
      AND expires_at >= now()
  ) INTO v_has_receipt;

  -- The sale's rep goes through to the create (20270412130000), checked and saved there with the sale.
  v_result := public.create_direct_order(
    p_customer_id, p_order_date, p_order_name, p_notes, p_items,
    p_performed_by, p_idempotency_key, p_customer_po_number, p_below_cost_reason, p_salesman_id
  );
  IF NOT v_has_receipt AND v_result->>'order_id' IS NOT NULL THEN
    BEGIN
      UPDATE public.idempotency_keys
      SET result = result || jsonb_build_object(
        '_direct_order_credit_notice', jsonb_build_object('customer_id', p_customer_id)
      )
      WHERE idempotency_key = p_idempotency_key AND operation = 'create_direct_order'
        AND request_actor_id = auth.uid() AND request_fingerprint IS NOT NULL
        AND result->>'order_id' = v_result->>'order_id';

      IF NOT FOUND THEN RAISE EXCEPTION 'DIRECT_ORDER_CREDIT_NOTICE_RECEIPT_MISSING'; END IF;
    EXCEPTION WHEN query_canceled OR OTHERS THEN
      RAISE LOG 'Could not authorize a direct order credit notice (SQLSTATE %)', SQLSTATE;
      RETURN v_result || jsonb_build_object('notice_marker_failed', true);
    END;
  END IF;

  RETURN v_result - '_direct_order_credit_notice';
END;
$function$;

ALTER FUNCTION public.create_direct_order_with_credit_notice(uuid, date, text, text, jsonb, uuid, text, text, text, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.create_direct_order_with_credit_notice(uuid, date, text, text, jsonb, uuid, text, text, text, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.create_direct_order_with_credit_notice(uuid, date, text, text, jsonb, uuid, text, text, text, uuid) TO authenticated;
COMMENT ON FUNCTION public.create_direct_order_with_credit_notice(uuid, date, text, text, jsonb, uuid, text, text, text, uuid) IS
  'Ordinary order save with caller-bound authority for the existing post-save credit notice.';

NOTIFY pgrst, 'reload schema';

DO $postflight$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM (VALUES
      ('public.create_direct_order(uuid,date,text,text,jsonb,uuid,text,text,text,uuid)', '995763b1b1050aa825b08d978aad64f8'),
      ('public.create_rush_order(uuid,jsonb,text,text,uuid,text,uuid)', 'c7ecf86ffbb2ceefc783a7933735a7a0'),
      ('public.create_direct_order_with_credit_notice(uuid,date,text,text,jsonb,uuid,text,text,text,uuid)', 'b08f1c507998fb7854bc55787b13a49d'),
      ('public._order_create_rep_check_20270412(uuid)', '144a4707106ffd9af98b0dd66472d9b7'),
      ('public._order_create_set_rep_20270412(uuid,uuid)', 'e3f5df55cbea445a8c8906c6f62b0f4b'),
      ('public.set_order_salesman(uuid,uuid,bigint,text)', 'e3e779eb6d262640f30b7e3bd00f2ede')
    ) AS expected(signature, body_hash)
    LEFT JOIN pg_catalog.pg_proc AS p ON p.oid = to_regprocedure(expected.signature)
    WHERE md5(replace(p.prosrc, chr(13), '')) IS DISTINCT FROM expected.body_hash
      OR p.proowner IS DISTINCT FROM 'postgres'::regrole
  )
  OR (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace
        AND proname IN ('create_direct_order', 'create_rush_order', 'create_direct_order_with_credit_notice')) <> 3
  OR (SELECT string_agg(p.oid::regprocedure::text || '=' || coalesce(p.proacl::text, ''), '|' ORDER BY p.proname)
        FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
         AND p.proname IN ('create_direct_order', 'create_rush_order', 'create_direct_order_with_credit_notice',
                           '_order_create_rep_check_20270412', '_order_create_set_rep_20270412'))
     IS DISTINCT FROM
       '_order_create_rep_check_20270412(uuid)={postgres=X/postgres}'
       || '|_order_create_set_rep_20270412(uuid,uuid)={postgres=X/postgres}'
       || '|create_direct_order(uuid,date,text,text,jsonb,uuid,text,text,text,uuid)={postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}'
       || '|create_direct_order_with_credit_notice(uuid,date,text,text,jsonb,uuid,text,text,text,uuid)={postgres=X/postgres,authenticated=X/postgres}'
       || '|create_rush_order(uuid,jsonb,text,text,uuid,text,uuid)={postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}' THEN
    RAISE EXCEPTION 'ORDER_CREATE_REP_POSTFLIGHT: a function, owner or grant is not as written';
  END IF;
END;
$postflight$;
