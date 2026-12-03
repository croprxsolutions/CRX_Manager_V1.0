-- #2742 (follow-up to #2617): a new direct order and a bulk import take the admin's below-cost reason in its own argument,
-- p_below_cost_reason, so the reason and its [shown:] list fingerprint reach the shown-list check (20270315073100) and are
-- never saved in the order notes, which sales reps can read. Contract: docs/plans/2026-11-29-below-cost-reason-off-order-notes-CONTRACT.md.
-- actor-binding-check: exempt -- the actor checks are 20261016140000's and the inner implementations' own, unchanged;
-- p_performed_by still must equal auth.uid() (ACTOR_MISMATCH).
-- idempotency-body-check: exempt -- p_idempotency_key is unchanged: create_direct_order keeps its required key, request
-- fingerprint and receipt; bulk_import_order keeps check_idempotency; the credit-notice wrapper delegates as before.
-- caller-analysis: create_direct_order :: NewOrder.tsx calls with named arguments and no p_below_cost_reason; the default keeps today's notes path
-- caller-analysis: bulk_import_order :: BulkOrderImport.tsx calls with named arguments and no p_below_cost_reason; the default keeps today's notes path
-- caller-analysis: create_direct_order_with_credit_notice :: no screen calls it yet; same grants (authenticated only)
--
-- WHAT:
-- 1. create_direct_order, create_direct_order_with_credit_notice and bulk_import_order are re-created with one more
--    argument, p_below_cost_reason text DEFAULT NULL (as duplicate_quote, 20261110160000): same owner, grants,
--    SECURITY DEFINER and search_path, one overload each.
-- 2. When p_below_cost_reason is not blank, it is the reason (payload {"below_cost_reason": ...}, the shape every other
--    p_below_cost_reason path sends); otherwise the notes' "Below-cost approved:" line is, exactly as today (older screens).
-- 3. create_direct_order is 20261016140000's body with the inner 20260812115237 wrapper written in (begin the below-cost
--    write, check_idempotency, _create_direct_order_below_cost_impl_20260810), so the reason is set once and not re-read
--    from the notes. p_below_cost_reason is not part of its request fingerprint (transport metadata, as duplicate_quote).
--    _create_direct_order_replay_impl_20261015 stays, unused, for the reverse.
-- 4. A "Below-cost approved:" line in the notes (an older screen's reason, with or without a [shown:] marker) is still
--    read as the reason when no p_below_cost_reason is sent, but it is removed from the notes before they are saved, so
--    no approval reason or fingerprint lands in saved order notes through these saves. Other notes are saved as sent.
--    The request fingerprint still hashes the notes as sent, so a retry of an earlier save still matches.
-- No row, column, table, trigger or helper change.
--
-- ROLLBACK: scripts/smoke/below-cost-reason-off-order-notes-reverse.sql re-creates the three old functions with their old
-- bodies and grants (roll back the screen that sends p_below_cost_reason first), proven by
-- scripts/smoke/prove-below-cost-reason-off-order-notes-real-schema.mjs.

SET LOCAL lock_timeout = '5s';

DO $preflight$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM (VALUES
      ('public.create_direct_order(uuid,date,text,text,jsonb,uuid,text,text)', '334f793153b61480da0da992daad37e1'),
      ('public.create_direct_order_with_credit_notice(uuid,date,text,text,jsonb,uuid,text,text)', 'd25d23f21688183e10a7d080a118fec9'),
      ('public.bulk_import_order(text,uuid,text,numeric,numeric,numeric,numeric,date,jsonb,text,text)', '5a081346f8d902fb2c54b5fb5ad0cd2a'),
      ('public._create_direct_order_replay_impl_20261015(uuid,date,text,text,jsonb,uuid,text,text)', 'f18495ee041dafa152e736ce93c0452f'),
      ('public._create_direct_order_below_cost_impl_20260810(uuid,date,text,text,jsonb,uuid,text,text)', '7562734e7e06eb38271fe3eb8eb9996d'),
      ('public._bulk_import_order_below_cost_impl_20260810(text,uuid,text,numeric,numeric,numeric,numeric,date,jsonb,text,text)', 'b878d0927ad5b6fea5732cb317bce187'),
      ('public._begin_below_cost_money_write(text,uuid,jsonb)', '57ec2deaa62c31d32905c6ed9d533748'),
      ('public.check_idempotency_intent(text,text,uuid,text)', 'edc73be809069669e8441eba7acf443d')
    ) AS expected(signature, body_hash)
    LEFT JOIN pg_catalog.pg_proc AS p ON p.oid = to_regprocedure(expected.signature)
    WHERE md5(replace(p.prosrc, chr(13), '')) IS DISTINCT FROM expected.body_hash
      OR p.proowner IS DISTINCT FROM 'postgres'::regrole
  ) THEN
    RAISE EXCEPTION 'BELOW_COST_NOTES_PREFLIGHT: a function this file replaces or calls is not the reviewed body, or this file already ran';
  END IF;
  IF (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace
        AND proname IN ('create_direct_order', 'create_direct_order_with_credit_notice', 'bulk_import_order')) <> 3 THEN
    RAISE EXCEPTION 'BELOW_COST_NOTES_PREFLIGHT: expected exactly one overload of each function';
  END IF;
  IF (SELECT string_agg(p.oid::regprocedure::text || '=' || coalesce(p.proacl::text, ''), '|' ORDER BY p.proname)
        FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
         AND p.proname IN ('create_direct_order', 'create_direct_order_with_credit_notice', 'bulk_import_order'))
     IS DISTINCT FROM
       'bulk_import_order(text,uuid,text,numeric,numeric,numeric,numeric,date,jsonb,text,text)={postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}'
       || '|create_direct_order(uuid,date,text,text,jsonb,uuid,text,text)={postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}'
       || '|create_direct_order_with_credit_notice(uuid,date,text,text,jsonb,uuid,text,text)={postgres=X/postgres,authenticated=X/postgres}' THEN
    RAISE EXCEPTION 'BELOW_COST_NOTES_PREFLIGHT: the grants are not the reviewed ones';
  END IF;
END;
$preflight$;

DROP FUNCTION public.create_direct_order_with_credit_notice(uuid, date, text, text, jsonb, uuid, text, text);
DROP FUNCTION public.create_direct_order(uuid, date, text, text, jsonb, uuid, text, text);
DROP FUNCTION public.bulk_import_order(text, uuid, text, numeric, numeric, numeric, numeric, date, jsonb, text, text);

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
  p_idempotency_key text DEFAULT NULL,
  p_below_cost_reason text DEFAULT NULL
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE
  v_notes text;
BEGIN
  -- The reason from p_below_cost_reason when one is sent, else the notes' approval line as before (#2742).
  PERFORM public._begin_below_cost_money_write('bulk_import_order', NULL,
    CASE WHEN p_below_cost_reason ~ '[^[:space:]]'
      THEN jsonb_build_object('below_cost_reason', p_below_cost_reason)
      ELSE to_jsonb(p_notes) END);
  IF p_idempotency_key IS NOT NULL THEN
    PERFORM public.check_idempotency(p_idempotency_key, 'bulk_import_order');
  END IF;
  -- #2742: the notes are saved where sales reps read them, so an approval line (an older screen's reason and any
  -- [shown:] marker) is read as the reason above but never saved. Notes without one are saved exactly as sent.
  v_notes := CASE WHEN p_notes ~ '(^|[\r\n])[[:blank:]]*Below-cost approved:'
    THEN NULLIF(btrim(regexp_replace(p_notes, '(^|\r\n|\r|\n)[[:blank:]]*Below-cost approved:[^\r\n]*', '', 'g'), E' \t\r\n'), '')
    ELSE p_notes END;
  RETURN public._bulk_import_order_below_cost_impl_20260810(
    p_order_number, p_customer_id, p_status, p_total_price, p_total_cost,
    p_total_profit, p_total_margin_pct, p_order_date, p_items, v_notes,
    p_idempotency_key
  );
END;
$function$;

ALTER FUNCTION public.create_direct_order(uuid, date, text, text, jsonb, uuid, text, text, text) OWNER TO postgres;
ALTER FUNCTION public.create_direct_order_with_credit_notice(uuid, date, text, text, jsonb, uuid, text, text, text) OWNER TO postgres;
ALTER FUNCTION public.bulk_import_order(text, uuid, text, numeric, numeric, numeric, numeric, date, jsonb, text, text, text) OWNER TO postgres;

REVOKE ALL ON FUNCTION public.create_direct_order(uuid, date, text, text, jsonb, uuid, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_direct_order(uuid, date, text, text, jsonb, uuid, text, text, text) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.create_direct_order_with_credit_notice(uuid, date, text, text, jsonb, uuid, text, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.create_direct_order_with_credit_notice(uuid, date, text, text, jsonb, uuid, text, text, text) TO authenticated;
REVOKE ALL ON FUNCTION public.bulk_import_order(text, uuid, text, numeric, numeric, numeric, numeric, date, jsonb, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bulk_import_order(text, uuid, text, numeric, numeric, numeric, numeric, date, jsonb, text, text, text) TO authenticated, service_role;

COMMENT ON FUNCTION public.create_direct_order_with_credit_notice(uuid, date, text, text, jsonb, uuid, text, text, text) IS
  'Ordinary order save with caller-bound authority for the existing post-save credit notice.';

NOTIFY pgrst, 'reload schema';

DO $postflight$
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
      OR p.provolatile <> 'v' OR p.proisstrict OR p.proretset
      OR p.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp']::text[]
  ) THEN
    RAISE EXCEPTION 'BELOW_COST_NOTES_POSTFLIGHT: a function is not the body, owner or settings this file installs';
  END IF;
  IF (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace
        AND proname IN ('create_direct_order', 'create_direct_order_with_credit_notice', 'bulk_import_order')) <> 3 THEN
    RAISE EXCEPTION 'BELOW_COST_NOTES_POSTFLIGHT: expected exactly one overload of each function';
  END IF;
  IF (SELECT string_agg(p.oid::regprocedure::text || '=' || coalesce(p.proacl::text, ''), '|' ORDER BY p.proname)
        FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
         AND p.proname IN ('create_direct_order', 'create_direct_order_with_credit_notice', 'bulk_import_order'))
     IS DISTINCT FROM
       'bulk_import_order(text,uuid,text,numeric,numeric,numeric,numeric,date,jsonb,text,text,text)={postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}'
       || '|create_direct_order(uuid,date,text,text,jsonb,uuid,text,text,text)={postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}'
       || '|create_direct_order_with_credit_notice(uuid,date,text,text,jsonb,uuid,text,text,text)={postgres=X/postgres,authenticated=X/postgres}' THEN
    RAISE EXCEPTION 'BELOW_COST_NOTES_POSTFLIGHT: the grants are not the reviewed ones';
  END IF;
END;
$postflight$;
