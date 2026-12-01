-- Rollback for 20270412130000_order_create_takes_rep.sql (its own reviewed migration when needed): roll back the
-- screen that sends p_salesman_id first. Re-creates create_direct_order (20270409140000's body) and create_rush_order
-- (20261016140000's body) with their old arguments and grants, and drops the two helpers. Sales reps already set stay.
-- Proven by scripts/smoke/prove-order-create-takes-rep-real-schema.mjs (the old bodies' md5s come back).
SET LOCAL lock_timeout = '5s';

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

DROP FUNCTION public._order_create_set_rep_20270412(uuid, uuid);
DROP FUNCTION public._order_create_rep_check_20270412(uuid);
