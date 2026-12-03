-- Rollback for 20270416020000_order_create_takes_rep.sql (its own reviewed migration when needed): roll back the
-- screen that sends p_salesman_id first. Re-creates create_direct_order (20270409140000's body) and create_rush_order
-- (20261016140000's body) and create_direct_order_with_credit_notice (20270409140000's body) with their old arguments
-- and grants, and drops the two helpers. Sales reps already set stay.
-- Known limit: a create receipt written with a rep keeps that fingerprint, so a retry of it through the old function
-- (within the 24 h replay window) is refused as a different request; the refusal carries the sale's order_id and New
-- Order opens it, so nothing is created twice. Accepted by Taha, 2 Dec.
-- It refuses autocommit, and any body, owner, setting or grant that is not as 20270416020000 left it.
-- Proven by scripts/smoke/prove-order-create-takes-rep-real-schema.mjs (the old bodies' md5s come back).
-- Run only as one transaction with psql -1 -v ON_ERROR_STOP=1 (or the Supabase migration apply); a plain autocommit psql run is unsupported (Q-A, accepted by Taha 2 Dec).
SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE order_create_takes_rep_reverse_tx ON COMMIT DROP AS
SELECT pg_current_xact_id()::text AS transaction_id;

DO $preflight$
BEGIN
  -- One transaction only: in autocommit a failed second drop would leave the first function missing (Sol r1 MED).
  -- Two checks: in autocommit the temp table is already gone, and a query naming it would fail before the message.
  IF to_regclass('pg_temp.order_create_takes_rep_reverse_tx') IS NULL THEN
    RAISE EXCEPTION 'ORDER_CREATE_REP_REVERSE_NOT_IN_TRANSACTION: apply this file as one transaction';
  END IF;
  IF (SELECT transaction_id FROM pg_temp.order_create_takes_rep_reverse_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'ORDER_CREATE_REP_REVERSE_NOT_IN_TRANSACTION: apply this file as one transaction';
  END IF;
  -- One fingerprint, here and in 20270416020000 (Taha, 2 Dec): body md5, owner, SECURITY DEFINER, settings, grants and the
  -- argument list with its defaults. Out of scope: default privileges and trigger definitions.
  -- A later change, or a grant revoked since (say, to switch a function off), is refused, never silently undone.
  IF EXISTS (
    SELECT 1
    FROM (VALUES
      ('public.create_direct_order(uuid,date,text,text,jsonb,uuid,text,text,text,uuid)', '948d02e6761351c252b0f55374dd7381'),
      ('public.create_rush_order(uuid,jsonb,text,text,uuid,text,uuid)', 'e1938d1db8f981e611055253a8724c5d'),
      ('public.create_direct_order_with_credit_notice(uuid,date,text,text,jsonb,uuid,text,text,text,uuid)', '01b7f19b673b15c2a9420c332abbcb76')
    ) AS expected(signature, fingerprint)
    LEFT JOIN pg_catalog.pg_proc AS p ON p.oid = to_regprocedure(expected.signature)
    WHERE md5(concat_ws('|', md5(replace(p.prosrc, chr(13), '')), p.proowner::regrole::text, p.prosecdef::text,
            coalesce(p.proconfig::text, ''), coalesce(p.proacl::text, ''), pg_get_function_arguments(p.oid)))
          IS DISTINCT FROM expected.fingerprint
  ) THEN
    RAISE EXCEPTION 'ORDER_CREATE_REP_REVERSE_PREFLIGHT: the functions are not as 20270416020000 left them (body, owner, security, settings, grants or arguments)';
  END IF;
END;
$preflight$;

DROP FUNCTION public.create_direct_order_with_credit_notice(uuid, date, text, text, jsonb, uuid, text, text, text, uuid);
DROP FUNCTION public.create_direct_order(uuid, date, text, text, jsonb, uuid, text, text, text, uuid);
DROP FUNCTION public.create_rush_order(uuid, jsonb, text, text, uuid, text, uuid);

CREATE FUNCTION public.create_direct_order(
  p_customer_id uuid,
  p_order_date date,
  p_order_name text DEFAULT NULL::text,
  p_notes text DEFAULT NULL::text,
  p_items jsonb DEFAULT '[]'::jsonb,
  p_performed_by uuid DEFAULT NULL::uuid,
  p_idempotency_key text DEFAULT NULL::text,
  p_customer_po_number text DEFAULT NULL::text,
  p_below_cost_reason text DEFAULT NULL::text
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
  ));
  v_replay := public.check_idempotency_intent(p_idempotency_key, 'create_direct_order', v_actor, v_fingerprint);
  IF v_replay IS NOT NULL AND jsonb_typeof(v_replay -> 'result') IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'IDEMPOTENCY_RESULT_INVALID';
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
  ));
  v_replay := public.check_idempotency_intent(p_idempotency_key, 'create_rush_order', v_actor, v_fingerprint);
  IF v_replay IS NOT NULL AND jsonb_typeof(v_replay -> 'result') IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'IDEMPOTENCY_RESULT_INVALID';
  END IF;
  v_result := public._create_rush_order_replay_impl_20261015(p_customer_id, p_items, p_notes, p_customer_po_number, p_performed_by, p_idempotency_key);
  IF v_replay IS NULL THEN
    PERFORM public._bind_replay_receipt_20261015(p_idempotency_key, 'create_rush_order', v_fingerprint);
  END IF;
  RETURN v_result;
END;
$function$;

ALTER FUNCTION public.create_direct_order(uuid, date, text, text, jsonb, uuid, text, text, text) OWNER TO postgres;
ALTER FUNCTION public.create_rush_order(uuid, jsonb, text, text, uuid, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.create_direct_order(uuid, date, text, text, jsonb, uuid, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_direct_order(uuid, date, text, text, jsonb, uuid, text, text, text) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.create_rush_order(uuid, jsonb, text, text, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_rush_order(uuid, jsonb, text, text, uuid, text) TO authenticated, service_role;

CREATE FUNCTION public.create_direct_order_with_credit_notice(
  p_customer_id uuid,
  p_order_date date,
  p_order_name text DEFAULT NULL,
  p_notes text DEFAULT NULL,
  p_items jsonb DEFAULT '[]'::jsonb,
  p_performed_by uuid DEFAULT NULL,
  p_idempotency_key text DEFAULT NULL,
  p_customer_po_number text DEFAULT NULL,
  p_below_cost_reason text DEFAULT NULL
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
    p_performed_by, p_idempotency_key, p_customer_po_number, p_below_cost_reason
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

ALTER FUNCTION public.create_direct_order_with_credit_notice(uuid, date, text, text, jsonb, uuid, text, text, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.create_direct_order_with_credit_notice(uuid, date, text, text, jsonb, uuid, text, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.create_direct_order_with_credit_notice(uuid, date, text, text, jsonb, uuid, text, text, text) TO authenticated;
COMMENT ON FUNCTION public.create_direct_order_with_credit_notice(uuid, date, text, text, jsonb, uuid, text, text, text) IS
  'Ordinary order save with caller-bound authority for the existing post-save credit notice.';

DROP FUNCTION public._order_create_set_rep_20270412(uuid, uuid);
DROP FUNCTION public._order_create_rep_check_20270412(uuid);

DO $postflight$
BEGIN
  -- The restored functions match staging's before 20270416020000 exactly (the same fingerprint it checks first).
  IF EXISTS (
    SELECT 1
    FROM (VALUES
      ('public.create_direct_order(uuid,date,text,text,jsonb,uuid,text,text,text)', 'efdf3fc280dacb8c6455635755e5b592'),
      ('public.create_rush_order(uuid,jsonb,text,text,uuid,text)', '76243877d15e6e27752492119d7e43c6'),
      ('public.create_direct_order_with_credit_notice(uuid,date,text,text,jsonb,uuid,text,text,text)', 'b0213f29367d8cc521fbd7ce7cf1046e')
    ) AS expected(signature, fingerprint)
    LEFT JOIN pg_catalog.pg_proc AS p ON p.oid = to_regprocedure(expected.signature)
    WHERE md5(concat_ws('|', md5(replace(p.prosrc, chr(13), '')), p.proowner::regrole::text, p.prosecdef::text,
            coalesce(p.proconfig::text, ''), coalesce(p.proacl::text, ''), pg_get_function_arguments(p.oid)))
          IS DISTINCT FROM expected.fingerprint
  ) THEN
    RAISE EXCEPTION 'ORDER_CREATE_REP_REVERSE_POSTFLIGHT: a restored function is not the reviewed one';
  END IF;
  IF (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace
        AND proname IN ('create_direct_order', 'create_rush_order', 'create_direct_order_with_credit_notice')) <> 3
     OR to_regprocedure('public._order_create_rep_check_20270412(uuid)') IS NOT NULL
     OR to_regprocedure('public._order_create_set_rep_20270412(uuid,uuid)') IS NOT NULL THEN
    RAISE EXCEPTION 'ORDER_CREATE_REP_REVERSE_POSTFLIGHT: expected one overload of each function and no helper';
  END IF;
END;
$postflight$;

NOTIFY pgrst, 'reload schema';
