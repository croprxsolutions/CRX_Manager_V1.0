-- Reverse of supabase/migrations/20270409140000_below_cost_reason_off_order_notes.sql (#2742).
-- Roll back the screen that sends p_below_cost_reason FIRST: after this, a call naming p_below_cost_reason fails
-- (no such function) instead of saving. Re-creates the three old functions with their old bodies and grants:
-- create_direct_order from 20261016140000, bulk_import_order from 20260812115237, the credit-notice wrapper from
-- 20270315150000. Proven by scripts/smoke/prove-below-cost-reason-off-order-notes-real-schema.mjs.
-- Apply as ONE transaction.
SET LOCAL lock_timeout = '5s';

DO $preflight$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM (VALUES
      ('public.create_direct_order(uuid,date,text,text,jsonb,uuid,text,text,text)', '17b893b20a3c90c931e6d13a358338da'),
      ('public.create_direct_order_with_credit_notice(uuid,date,text,text,jsonb,uuid,text,text,text)', 'c157da324c16dd8ab9555fd72145a1ee'),
      ('public.bulk_import_order(text,uuid,text,numeric,numeric,numeric,numeric,date,jsonb,text,text,text)', '3cde1be620b3ae5b76a42cc930c7306e')
    ) AS expected(signature, body_hash)
    LEFT JOIN pg_catalog.pg_proc AS p ON p.oid = to_regprocedure(expected.signature)
    WHERE md5(replace(p.prosrc, chr(13), '')) IS DISTINCT FROM expected.body_hash
      OR p.proowner IS DISTINCT FROM 'postgres'::regrole OR NOT p.prosecdef
      OR p.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp']::text[]
  ) THEN
    RAISE EXCEPTION 'BELOW_COST_NOTES_REVERSE_PREFLIGHT: a function is not the expected body, owner or settings';
  END IF;
  IF (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace
        AND proname IN ('create_direct_order', 'create_direct_order_with_credit_notice', 'bulk_import_order')) <> 3 THEN
    RAISE EXCEPTION 'BELOW_COST_NOTES_REVERSE_PREFLIGHT: expected exactly one overload of each function';
  END IF;
  IF (SELECT string_agg(p.oid::regprocedure::text || '=' || coalesce(p.proacl::text, ''), '|' ORDER BY p.proname)
        FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
         AND p.proname IN ('create_direct_order', 'create_direct_order_with_credit_notice', 'bulk_import_order'))
     IS DISTINCT FROM
       'bulk_import_order(text,uuid,text,numeric,numeric,numeric,numeric,date,jsonb,text,text,text)={postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}'
       || '|create_direct_order(uuid,date,text,text,jsonb,uuid,text,text,text)={postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}'
       || '|create_direct_order_with_credit_notice(uuid,date,text,text,jsonb,uuid,text,text,text)={postgres=X/postgres,authenticated=X/postgres}' THEN
    RAISE EXCEPTION 'BELOW_COST_NOTES_REVERSE_PREFLIGHT: the grants are not the expected ones';
  END IF;
END;
$preflight$;

DROP FUNCTION public.create_direct_order_with_credit_notice(uuid, date, text, text, jsonb, uuid, text, text, text);
DROP FUNCTION public.create_direct_order(uuid, date, text, text, jsonb, uuid, text, text, text);
DROP FUNCTION public.bulk_import_order(text, uuid, text, numeric, numeric, numeric, numeric, date, jsonb, text, text, text);

CREATE FUNCTION public.create_direct_order(
  p_customer_id uuid,
  p_order_date date,
  p_order_name text DEFAULT NULL::text,
  p_notes text DEFAULT NULL::text,
  p_items jsonb DEFAULT '[]'::jsonb,
  p_performed_by uuid DEFAULT NULL::uuid,
  p_idempotency_key text DEFAULT NULL::text,
  p_customer_po_number text DEFAULT NULL::text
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
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED: create_direct_order requires p_idempotency_key' USING ERRCODE = '22023';
  END IF;
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF p_performed_by IS NOT NULL AND p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH';
  END IF;
  -- p_items is fingerprinted as sent: a reordered line list is a different request. p_notes carries
  -- any below-cost approval note, so a retry adding one is a different request too (the refused
  -- attempt it follows wrote no receipt).
  v_fingerprint := public._replay_fingerprint_20261015(jsonb_build_object(
    'actor_id', v_actor,
    'customer_id', p_customer_id,
    'order_date', p_order_date,
    'order_name', p_order_name,
    'notes', p_notes,
    'items', p_items,
    'customer_po_number', p_customer_po_number
  ));
  v_replay := public.check_idempotency_intent(p_idempotency_key, 'create_direct_order', v_actor, v_fingerprint);
  IF v_replay IS NOT NULL AND jsonb_typeof(v_replay -> 'result') IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'IDEMPOTENCY_RESULT_INVALID';
  END IF;
  v_result := public._create_direct_order_replay_impl_20261015(p_customer_id, p_order_date, p_order_name, p_notes, p_items, p_performed_by, p_idempotency_key, p_customer_po_number);
  IF v_replay IS NULL THEN
    PERFORM public._bind_replay_receipt_20261015(p_idempotency_key, 'create_direct_order', v_fingerprint);
  END IF;
  RETURN v_result;
END;
$function$;

CREATE FUNCTION public.bulk_import_order(
  p_order_number text,
  p_customer_id uuid,
  p_status text,
  p_total_price numeric,
  p_total_cost numeric,
  p_total_profit numeric,
  p_total_margin_pct numeric,
  p_order_date date,
  p_items jsonb,
  p_notes text DEFAULT NULL,
  p_idempotency_key text DEFAULT NULL
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
BEGIN
  PERFORM public._begin_below_cost_money_write('bulk_import_order', NULL, to_jsonb(p_notes));
  IF p_idempotency_key IS NOT NULL THEN
    PERFORM public.check_idempotency(p_idempotency_key, 'bulk_import_order');
  END IF;
  RETURN public._bulk_import_order_below_cost_impl_20260810(
    p_order_number, p_customer_id, p_status, p_total_price, p_total_cost,
    p_total_profit, p_total_margin_pct, p_order_date, p_items, p_notes,
    p_idempotency_key
  );
END;
$function$;

CREATE FUNCTION public.create_direct_order_with_credit_notice(
  p_customer_id uuid,
  p_order_date date,
  p_order_name text DEFAULT NULL,
  p_notes text DEFAULT NULL,
  p_items jsonb DEFAULT '[]'::jsonb,
  p_performed_by uuid DEFAULT NULL,
  p_idempotency_key text DEFAULT NULL,
  p_customer_po_number text DEFAULT NULL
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

  v_result := public.create_direct_order(
    p_customer_id, p_order_date, p_order_name, p_notes, p_items,
    p_performed_by, p_idempotency_key, p_customer_po_number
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

ALTER FUNCTION public.create_direct_order(uuid, date, text, text, jsonb, uuid, text, text) OWNER TO postgres;
ALTER FUNCTION public.bulk_import_order(text, uuid, text, numeric, numeric, numeric, numeric, date, jsonb, text, text) OWNER TO postgres;
ALTER FUNCTION public.create_direct_order_with_credit_notice(uuid, date, text, text, jsonb, uuid, text, text) OWNER TO postgres;

REVOKE ALL ON FUNCTION public.create_direct_order(uuid, date, text, text, jsonb, uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_direct_order(uuid, date, text, text, jsonb, uuid, text, text) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.bulk_import_order(text, uuid, text, numeric, numeric, numeric, numeric, date, jsonb, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bulk_import_order(text, uuid, text, numeric, numeric, numeric, numeric, date, jsonb, text, text) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.create_direct_order_with_credit_notice(uuid, date, text, text, jsonb, uuid, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.create_direct_order_with_credit_notice(uuid, date, text, text, jsonb, uuid, text, text) TO authenticated;

COMMENT ON FUNCTION public.create_direct_order_with_credit_notice(uuid, date, text, text, jsonb, uuid, text, text) IS
  'Ordinary order save with caller-bound authority for the existing post-save credit notice.';

NOTIFY pgrst, 'reload schema';

DO $postflight$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM (VALUES
      ('public.create_direct_order(uuid,date,text,text,jsonb,uuid,text,text)', '334f793153b61480da0da992daad37e1'),
      ('public.create_direct_order_with_credit_notice(uuid,date,text,text,jsonb,uuid,text,text)', 'd25d23f21688183e10a7d080a118fec9'),
      ('public.bulk_import_order(text,uuid,text,numeric,numeric,numeric,numeric,date,jsonb,text,text)', '5a081346f8d902fb2c54b5fb5ad0cd2a')
    ) AS expected(signature, body_hash)
    LEFT JOIN pg_catalog.pg_proc AS p ON p.oid = to_regprocedure(expected.signature)
    WHERE md5(replace(p.prosrc, chr(13), '')) IS DISTINCT FROM expected.body_hash
      OR p.proowner IS DISTINCT FROM 'postgres'::regrole OR NOT p.prosecdef
      OR p.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp']::text[]
  ) THEN
    RAISE EXCEPTION 'BELOW_COST_NOTES_REVERSE_POSTFLIGHT: a function is not the expected body, owner or settings';
  END IF;
  IF (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace
        AND proname IN ('create_direct_order', 'create_direct_order_with_credit_notice', 'bulk_import_order')) <> 3 THEN
    RAISE EXCEPTION 'BELOW_COST_NOTES_REVERSE_POSTFLIGHT: expected exactly one overload of each function';
  END IF;
  IF (SELECT string_agg(p.oid::regprocedure::text || '=' || coalesce(p.proacl::text, ''), '|' ORDER BY p.proname)
        FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
         AND p.proname IN ('create_direct_order', 'create_direct_order_with_credit_notice', 'bulk_import_order'))
     IS DISTINCT FROM
       'bulk_import_order(text,uuid,text,numeric,numeric,numeric,numeric,date,jsonb,text,text)={postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}'
       || '|create_direct_order(uuid,date,text,text,jsonb,uuid,text,text)={postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}'
       || '|create_direct_order_with_credit_notice(uuid,date,text,text,jsonb,uuid,text,text)={postgres=X/postgres,authenticated=X/postgres}' THEN
    RAISE EXCEPTION 'BELOW_COST_NOTES_REVERSE_POSTFLIGHT: the grants are not the expected ones';
  END IF;
END;
$postflight$;
