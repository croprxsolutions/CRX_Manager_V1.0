-- Roll back 20270426200000_office_supplier_po_actions.
-- Revert the Office PO screen first. Run this file in one transaction and stop on any drift.
-- This does not delete Office-created PO or activity records.
SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE office_po_reverse_xact ON COMMIT DROP AS
SELECT pg_current_xact_id()::text AS xid;

CREATE TEMP TABLE office_po_reverse_before ON COMMIT DROP AS
SELECT 'public.' || p.oid::regprocedure::text AS signature,
       p.prosrc,
       p.prosecdef,
       p.proisstrict,
       p.provolatile,
       p.proleakproof,
       p.proowner,
       p.proconfig,
       pg_get_function_arguments(p.oid) AS arguments,
       CASE WHEN p.proacl IS NULL THEN '<default>' ELSE COALESCE((
         SELECT string_agg(g, chr(31) ORDER BY g) FROM (
           SELECT CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END || ':'
             || a.privilege_type || ':' || a.is_grantable::text || ':' || a.grantor::regrole::text AS g
           FROM aclexplode(p.proacl) a
         ) acl_rows
       ), '<empty>') END AS grants_fingerprint,
       md5(replace(p.prosrc, chr(13), '') || '|' || p.prosecdef::text || '|' || p.proisstrict::text || '|'
         || p.provolatile::text || '|' || p.proleakproof::text || '|' || p.proowner::regrole::text || '|'
         || COALESCE((SELECT string_agg(c, chr(31) ORDER BY c) FROM unnest(p.proconfig) AS u(c)), '<none>') || '|'
         || pg_get_function_arguments(p.oid) || '|'
         || CASE WHEN p.proacl IS NULL THEN '<default>' ELSE COALESCE((
           SELECT string_agg(g, chr(31) ORDER BY g) FROM (
             SELECT CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END || ':'
               || a.privilege_type || ':' || a.is_grantable::text || ':' || a.grantor::regrole::text AS g
             FROM aclexplode(p.proacl) a
           ) acl_rows
         ), '<empty>') END) AS fingerprint
FROM pg_proc p
WHERE p.oid IN (
  to_regprocedure('public.submit_purchase_order(uuid,uuid,text)'),
  to_regprocedure('public.cancel_purchase_order(uuid,text,uuid,text)'),
  to_regprocedure('public._section9_submit_purchase_order_serialized(uuid,uuid,text)'),
  to_regprocedure('public._section9_cancel_purchase_order_serialized(uuid,text,uuid,text)'),
  to_regprocedure('public._submit_purchase_order_replay_impl_20261015(uuid,uuid,text)'),
  to_regprocedure('public._cancel_purchase_order_replay_impl_20261015(uuid,text,uuid,text)'),
  to_regprocedure('public.is_office()')
);

CREATE TEMP TABLE office_po_reverse_replacements(
  signature text PRIMARY KEY,
  old_gate text NOT NULL,
  old_message text NOT NULL DEFAULT '',
  new_gate text NOT NULL,
  new_message text NOT NULL DEFAULT ''
) ON COMMIT DROP;

INSERT INTO office_po_reverse_replacements VALUES
 ('public.submit_purchase_order(uuid,uuid,text)',
  'IF NOT (public.is_admin() OR public.is_sales_rep()) THEN','',
  'IF NOT (public.is_admin() OR public.is_sales_rep() OR public.is_office()) THEN',''),
 ('public.cancel_purchase_order(uuid,text,uuid,text)',
  'IF NOT (public.is_admin() OR public.is_sales_rep()) THEN',
  'INSUFFICIENT_ROLE: only admins or sales reps can cancel purchase orders',
  'IF NOT (public.is_admin() OR public.is_sales_rep() OR public.is_office()) THEN',
  'INSUFFICIENT_ROLE: only active admins, sales reps, or Office staff can cancel purchase orders'),
 ('public._section9_submit_purchase_order_serialized(uuid,uuid,text)',
  'IF NOT (is_admin() OR is_sales_rep()) THEN','',
  'IF NOT (is_admin() OR is_sales_rep() OR public.is_office()) THEN',''),
 ('public._section9_cancel_purchase_order_serialized(uuid,text,uuid,text)',
  'IF NOT (is_admin() OR is_sales_rep()) THEN',
  'INSUFFICIENT_ROLE: only admins or sales reps can cancel purchase orders',
  'IF NOT (is_admin() OR is_sales_rep() OR public.is_office()) THEN',
  'INSUFFICIENT_ROLE: only active admins, sales reps, or Office staff can cancel purchase orders');

DO $preflight$
DECLARE v_xid text; v_count integer;
BEGIN
  SELECT xid INTO v_xid FROM pg_temp.office_po_reverse_xact;
  IF v_xid IS DISTINCT FROM pg_current_xact_id()::text THEN RAISE EXCEPTION 'OFFICE_PO_REVERSE: run this file in one transaction'; END IF;
  IF NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE name='20270426200000_office_supplier_po_actions') THEN
    RAISE EXCEPTION 'OFFICE_PO_REVERSE: forward migration is not recorded';
  END IF;
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.purchase_orders'::regclass)
     OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.purchase_order_items'::regclass) THEN
    RAISE EXCEPTION 'OFFICE_PO_REVERSE: row level security is not enabled on both PO tables';
  END IF;
  IF (SELECT count(*) FROM pg_temp.office_po_reverse_before)<>7 THEN RAISE EXCEPTION 'OFFICE_PO_REVERSE: required function missing'; END IF;
  IF EXISTS (
    SELECT 1
    FROM (VALUES
      ('submit_purchase_order'),
      ('cancel_purchase_order'),
      ('_section9_submit_purchase_order_serialized'),
      ('_section9_cancel_purchase_order_serialized'),
      ('_submit_purchase_order_replay_impl_20261015'),
      ('_cancel_purchase_order_replay_impl_20261015'),
      ('is_office')
    ) expected(proname)
    WHERE (SELECT count(*) FROM pg_proc p
           JOIN pg_namespace n ON n.oid = p.pronamespace
           WHERE n.nspname = 'public' AND p.proname = expected.proname) <> 1
  ) THEN RAISE EXCEPTION 'OFFICE_PO_REVERSE: a required function name has an overload; stop'; END IF;
  IF EXISTS (
    SELECT 1 FROM (VALUES
      ('public.submit_purchase_order(uuid,uuid,text)','ae4fc149a8c7d141210c27c7f3ba136f'),
      ('public.cancel_purchase_order(uuid,text,uuid,text)','ca4368d8cb15376274ee63ce6105e767'),
      ('public._section9_submit_purchase_order_serialized(uuid,uuid,text)','3cb27b86ae81171e459e76665e77c07d'),
      ('public._section9_cancel_purchase_order_serialized(uuid,text,uuid,text)','3f005fbe14e718f8fc14d5b9bb9d31cb'),
      ('public._submit_purchase_order_replay_impl_20261015(uuid,uuid,text)','288dd9fe46876b3c1f6e3c74ae324066'),
      ('public._cancel_purchase_order_replay_impl_20261015(uuid,text,uuid,text)','5f625a2eec88ecb6b1685e2bcfe5465f'),
      ('public.is_office()','71c198844ddb03f8d86ce7035de8eb55')
    ) expected(signature,fingerprint)
    LEFT JOIN pg_temp.office_po_reverse_before actual USING(signature)
    WHERE actual.fingerprint IS DISTINCT FROM expected.fingerprint
  ) THEN RAISE EXCEPTION 'OFFICE_PO_REVERSE: function fingerprint drift; stop'; END IF;

  SELECT count(*) INTO v_count FROM pg_policies WHERE schemaname='public' AND tablename='purchase_orders'
    AND policyname='po_select' AND permissive='PERMISSIVE' AND roles=ARRAY['authenticated']::name[]
    AND cmd='SELECT' AND regexp_replace(qual,'[[:space:]]','','g')='(is_admin()ORis_sales_rep()OR(SELECTis_office()ASis_office))';
  IF v_count<>1 OR (SELECT count(*) FROM pg_policies WHERE schemaname='public' AND tablename='purchase_orders' AND cmd IN ('SELECT','ALL'))<>1 THEN
    RAISE EXCEPTION 'OFFICE_PO_REVERSE: purchase_orders SELECT or ALL policy drift'; END IF;
  SELECT count(*) INTO v_count FROM pg_policies WHERE schemaname='public' AND tablename='purchase_order_items'
    AND policyname='po_items_select' AND permissive='PERMISSIVE' AND roles=ARRAY['authenticated']::name[]
    AND cmd='SELECT' AND regexp_replace(qual,'[[:space:]]','','g')='(is_admin()ORis_sales_rep()OR(SELECTis_office()ASis_office))';
  IF v_count<>1 OR (SELECT count(*) FROM pg_policies WHERE schemaname='public' AND tablename='purchase_order_items' AND cmd IN ('SELECT','ALL'))<>1 THEN
    RAISE EXCEPTION 'OFFICE_PO_REVERSE: purchase_order_items SELECT or ALL policy drift'; END IF;
END
$preflight$;

-- Restore the previously reviewed definitions explicitly. Sources: batch4c, gauntlet boundaries,
-- and PO close-short. Only the Office role predicate and cancellation refusal wording are removed.
CREATE OR REPLACE FUNCTION public.submit_purchase_order(
  p_po_id uuid,
  p_performed_by uuid,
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
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED: submit_purchase_order requires p_idempotency_key' USING ERRCODE = '22023';
  END IF;
  -- The body's first steps, in its order and with its messages.
  PERFORM pg_advisory_xact_lock(73492009);
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF p_performed_by IS DISTINCT FROM v_actor THEN RAISE EXCEPTION 'ACTOR_MISMATCH'; END IF;
  IF NOT (public.is_admin() OR public.is_sales_rep()) THEN RAISE EXCEPTION 'INSUFFICIENT_ROLE'; END IF;
  v_fingerprint := public._replay_fingerprint_20261015(jsonb_build_object(
    'actor_id', v_actor, 'po_id', p_po_id));
  v_replay := public.check_idempotency_intent(p_idempotency_key, 'submit_purchase_order', v_actor, v_fingerprint);
  IF v_replay IS NOT NULL AND jsonb_typeof(v_replay -> 'result') IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'IDEMPOTENCY_RESULT_INVALID';
  END IF;
  v_result := public._submit_purchase_order_replay_impl_20261015(p_po_id, p_performed_by, p_idempotency_key);
  IF v_replay IS NULL THEN
    PERFORM public._bind_replay_receipt_20261015(p_idempotency_key, 'submit_purchase_order', v_fingerprint);
  END IF;
  RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.cancel_purchase_order(
  p_po_id uuid,
  p_reason text DEFAULT 'Cancelled'::text,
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
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED: cancel_purchase_order requires p_idempotency_key' USING ERRCODE = '22023';
  END IF;
  -- The body's first steps, in its order and with its messages.
  PERFORM pg_advisory_xact_lock(73492009);
  IF v_actor IS NULL THEN RAISE EXCEPTION 'Authentication required'; END IF;
  IF p_performed_by IS NOT NULL AND p_performed_by <> v_actor THEN
    RAISE EXCEPTION 'Actor mismatch';
  END IF;
  IF NOT (public.is_admin() OR public.is_sales_rep()) THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE: only admins or sales reps can cancel purchase orders';
  END IF;
  v_fingerprint := public._replay_fingerprint_20261015(jsonb_build_object(
    'actor_id', v_actor, 'po_id', p_po_id, 'reason', p_reason));
  v_replay := public.check_idempotency_intent(p_idempotency_key, 'cancel_purchase_order', v_actor, v_fingerprint);
  IF v_replay IS NOT NULL AND jsonb_typeof(v_replay -> 'result') IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'IDEMPOTENCY_RESULT_INVALID';
  END IF;
  v_result := public._cancel_purchase_order_replay_impl_20261015(p_po_id, p_reason, p_performed_by, p_idempotency_key);
  IF v_replay IS NULL THEN
    PERFORM public._bind_replay_receipt_20261015(p_idempotency_key, 'cancel_purchase_order', v_fingerprint);
  END IF;
  RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public._section9_submit_purchase_order_serialized(
  p_po_id uuid,
  p_performed_by uuid,
  p_idempotency_key text DEFAULT NULL::text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_status text;
  v_po_number text;
  v_existing jsonb;
  v_result jsonb;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF p_performed_by IS DISTINCT FROM v_actor THEN RAISE EXCEPTION 'ACTOR_MISMATCH'; END IF;
  IF NOT (is_admin() OR is_sales_rep()) THEN RAISE EXCEPTION 'INSUFFICIENT_ROLE'; END IF;

  IF p_idempotency_key IS NOT NULL THEN
    v_existing := check_idempotency(p_idempotency_key, 'submit_purchase_order');
    IF v_existing IS NOT NULL THEN RETURN v_existing; END IF;
  END IF;

  SELECT status, po_number
    INTO v_status, v_po_number
  FROM purchase_orders
  WHERE id = p_po_id
  FOR UPDATE;

  IF NOT FOUND THEN RAISE EXCEPTION 'PURCHASE_ORDER_NOT_FOUND'; END IF;
  IF v_status <> 'draft' THEN
    RAISE EXCEPTION 'PO_SUBMIT_REQUIRES_DRAFT: %', v_status;
  END IF;

  UPDATE purchase_orders
  SET status = 'submitted',
      submitted_date = (now() AT TIME ZONE 'America/Chicago')::date,
      updated_at = now()
  WHERE id = p_po_id;

  INSERT INTO activity_feed (
    event_type, description, performed_by, related_entity_type, related_entity_id
  ) VALUES (
    'po_submitted',
    'PO ' || COALESCE(v_po_number, '') || ' submitted',
    v_actor, 'purchase_order', p_po_id
  );

  v_result := jsonb_build_object('status', 'submitted', 'po_id', p_po_id);
  IF p_idempotency_key IS NOT NULL THEN
    PERFORM save_idempotency(p_idempotency_key, 'submit_purchase_order', v_result);
  END IF;

  RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public._section9_cancel_purchase_order_serialized(
  p_po_id uuid,
  p_reason text DEFAULT 'Cancelled'::text,
  p_performed_by uuid DEFAULT NULL::uuid,
  p_idempotency_key text DEFAULT NULL::text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_po record;
  v_actor uuid;
  v_cached_result jsonb;
  v_result jsonb;
  v_received_qty numeric;
  v_active_bill_count integer;
BEGIN
  v_actor := auth.uid();
  IF v_actor IS NULL THEN RAISE EXCEPTION 'Authentication required'; END IF;
  IF p_performed_by IS NOT NULL AND p_performed_by <> v_actor THEN
    RAISE EXCEPTION 'Actor mismatch';
  END IF;
  IF NOT (is_admin() OR is_sales_rep()) THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE: only admins or sales reps can cancel purchase orders';
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    v_cached_result := check_idempotency(p_idempotency_key, 'cancel_purchase_order');
    IF v_cached_result IS NOT NULL THEN RETURN v_cached_result; END IF;
  END IF;

  SELECT * INTO v_po FROM purchase_orders WHERE id = p_po_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Purchase order not found'; END IF;

  IF v_po.status = 'cancelled' THEN
    v_result := jsonb_build_object('status', 'already_cancelled', 'po_id', p_po_id, 'po_number', v_po.po_number);
    IF p_idempotency_key IS NOT NULL THEN
      PERFORM save_idempotency(p_idempotency_key, 'cancel_purchase_order', v_result);
    END IF;
    RETURN v_result;
  END IF;

  IF v_po.status = 'closed' THEN
    RAISE EXCEPTION 'PO_CLOSED: cannot cancel PO %: it was already closed short', v_po.po_number;
  END IF;

  SELECT count(*) INTO v_active_bill_count FROM vendor_bills
  WHERE purchase_order_id = p_po_id AND status NOT IN ('voided') AND deleted_at IS NULL;

  IF v_active_bill_count > 0 THEN
    RAISE EXCEPTION 'PO_HAS_ACTIVE_BILLS: cannot cancel PO % — % active vendor bill(s) reference it. Void the bill(s) first.',
      v_po.po_number, v_active_bill_count;
  END IF;

  SELECT COALESCE(SUM(quantity_received), 0) INTO v_received_qty
  FROM purchase_order_items WHERE purchase_order_id = p_po_id;

  IF v_received_qty > 0 THEN
    RAISE EXCEPTION 'Cannot cancel PO %: % units already received. Use Close Short to stop waiting for the rest.',
      v_po.po_number, v_received_qty;
  END IF;

  IF v_po.status = 'fully_received' THEN
    RAISE EXCEPTION 'Cannot cancel PO %: already fully received', v_po.po_number;
  END IF;

  UPDATE purchase_orders SET status = 'cancelled', cancelled_at = now(),
    cancelled_by = v_actor,
    cancel_reason = COALESCE(NULLIF(TRIM(p_reason), ''), 'Cancelled'),
    updated_at = now()
  WHERE id = p_po_id;

  INSERT INTO activity_feed (
    event_type, description, performed_by, related_entity_type, related_entity_id
  ) VALUES (
    'po_cancelled',
    'Purchase order ' || v_po.po_number || ' cancelled. Reason: '
      || COALESCE(NULLIF(TRIM(p_reason), ''), 'Cancelled'),
    v_actor, 'purchase_order', p_po_id
  );

  v_result := jsonb_build_object('status', 'cancelled', 'po_id', p_po_id, 'po_number', v_po.po_number);

  IF p_idempotency_key IS NOT NULL THEN
    PERFORM save_idempotency(p_idempotency_key, 'cancel_purchase_order', v_result);
  END IF;

  RETURN v_result;
END;
$function$;

ALTER POLICY po_select ON public.purchase_orders USING (is_admin() OR is_sales_rep());
ALTER POLICY po_items_select ON public.purchase_order_items USING (is_admin() OR is_sales_rep());

DO $postflight$
DECLARE r record; v_expected text; v_count integer;
BEGIN
  FOR r IN SELECT * FROM pg_temp.office_po_reverse_replacements LOOP
    SELECT prosrc INTO STRICT v_expected FROM pg_temp.office_po_reverse_before WHERE signature=r.signature;
    v_expected := replace(v_expected,r.new_gate,r.old_gate);
    IF r.new_message<>'' THEN v_expected:=replace(v_expected,r.new_message,r.old_message); END IF;
    IF replace((SELECT p.prosrc FROM pg_proc p WHERE p.oid=to_regprocedure(r.signature)),chr(13),'')
       IS DISTINCT FROM replace(v_expected,chr(13),'') THEN
      RAISE EXCEPTION 'OFFICE_PO_REVERSE: % did not return to its exact original body',r.signature;
    END IF;
  END LOOP;

  SELECT count(*) INTO v_count FROM pg_policies WHERE schemaname='public' AND tablename='purchase_orders'
    AND policyname='po_select' AND permissive='PERMISSIVE' AND roles=ARRAY['authenticated']::name[]
    AND cmd='SELECT' AND qual='(is_admin() OR is_sales_rep())';
  IF v_count<>1 OR (SELECT count(*) FROM pg_policies WHERE schemaname='public' AND tablename='purchase_orders' AND cmd IN ('SELECT','ALL'))<>1 THEN
    RAISE EXCEPTION 'OFFICE_PO_REVERSE: purchase_orders policy not restored'; END IF;
  SELECT count(*) INTO v_count FROM pg_policies WHERE schemaname='public' AND tablename='purchase_order_items'
    AND policyname='po_items_select' AND permissive='PERMISSIVE' AND roles=ARRAY['authenticated']::name[]
    AND cmd='SELECT' AND qual='(is_admin() OR is_sales_rep())';
  IF v_count<>1 OR (SELECT count(*) FROM pg_policies WHERE schemaname='public' AND tablename='purchase_order_items' AND cmd IN ('SELECT','ALL'))<>1 THEN
    RAISE EXCEPTION 'OFFICE_PO_REVERSE: purchase_order_items policy not restored'; END IF;

  IF EXISTS (
    SELECT 1 FROM (VALUES
      ('public.submit_purchase_order(uuid,uuid,text)','98401c8de44201ba1db3df5c015e318c'),
      ('public.cancel_purchase_order(uuid,text,uuid,text)','e918d80cd3922103a8731cb6e8ecd606'),
      ('public._section9_submit_purchase_order_serialized(uuid,uuid,text)','c2ef24e77ed5fbd9526954aa82a0114e'),
      ('public._section9_cancel_purchase_order_serialized(uuid,text,uuid,text)','b17a2bf79ef580b6750af38865465e43')
    ) expected(signature,fingerprint)
    JOIN pg_proc p ON p.oid=to_regprocedure(expected.signature)
    WHERE md5(replace(p.prosrc,chr(13),'') || '|' || p.prosecdef::text || '|' || p.proisstrict::text || '|'
      || p.provolatile::text || '|' || p.proleakproof::text || '|' || p.proowner::regrole::text || '|'
      || COALESCE((SELECT string_agg(c,chr(31) ORDER BY c) FROM unnest(p.proconfig) AS u(c)),'<none>') || '|'
      || pg_get_function_arguments(p.oid) || '|'
      || CASE WHEN p.proacl IS NULL THEN '<default>' ELSE COALESCE((SELECT string_agg(g,chr(31) ORDER BY g) FROM (
        SELECT CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END || ':' || a.privilege_type || ':'
          || a.is_grantable::text || ':' || a.grantor::regrole::text AS g FROM aclexplode(p.proacl) a
      ) acl_rows),'<empty>') END) IS DISTINCT FROM expected.fingerprint
  ) THEN RAISE EXCEPTION 'OFFICE_PO_REVERSE: original role-check function fingerprint was not restored'; END IF;

  IF EXISTS (
    SELECT 1 FROM pg_temp.office_po_reverse_before b JOIN pg_proc p ON p.oid=to_regprocedure(b.signature)
    WHERE b.signature IN ('public._submit_purchase_order_replay_impl_20261015(uuid,uuid,text)',
      'public._cancel_purchase_order_replay_impl_20261015(uuid,text,uuid,text)','public.is_office()')
      AND md5(replace(p.prosrc,chr(13),'') || '|' || p.prosecdef::text || '|' || p.proisstrict::text || '|'
        || p.provolatile::text || '|' || p.proleakproof::text || '|' || p.proowner::regrole::text || '|'
        || COALESCE((SELECT string_agg(c,chr(31) ORDER BY c) FROM unnest(p.proconfig) AS u(c)),'<none>') || '|'
        || pg_get_function_arguments(p.oid) || '|'
        || CASE WHEN p.proacl IS NULL THEN '<default>' ELSE COALESCE((SELECT string_agg(g,chr(31) ORDER BY g) FROM (
          SELECT CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END || ':' || a.privilege_type || ':'
            || a.is_grantable::text || ':' || a.grantor::regrole::text AS g FROM aclexplode(p.proacl) a
        ) acl_rows),'<empty>') END) IS DISTINCT FROM b.fingerprint
  ) THEN RAISE EXCEPTION 'OFFICE_PO_REVERSE: unchanged helper or replay wrapper drifted'; END IF;
END
$postflight$;
