-- #3557: an active sales rep may schedule a follow-up only when at least one
-- of the two customer-facing staff pages that expose this action is allowed.
-- Admin access and all other roles keep their existing behavior.
CREATE OR REPLACE FUNCTION public.create_followup_delivery(
  p_original_delivery_id uuid,
  p_scheduled_date date DEFAULT NULL::date,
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
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED: create_followup_delivery requires p_idempotency_key' USING ERRCODE = '22023';
  END IF;
  -- Preserve the existing actor binding and refuse a rep whose scheduling pages are both denied.
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF p_performed_by IS NOT NULL AND p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH';
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM public.profiles
    WHERE id = v_actor
      AND is_active = true
      AND (
        role = 'admin'
        OR (
          role = 'sales_rep'
          AND (
            NOT COALESCE('deliveries' = ANY(denied_pages), false)
            OR NOT COALESCE('delivery-remainders' = ANY(denied_pages), false)
          )
        )
      )
  ) THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE';
  END IF;
  v_fingerprint := public._replay_fingerprint_20261015(jsonb_build_object(
    'actor_id', v_actor, 'original_delivery_id', p_original_delivery_id,
    'scheduled_date', p_scheduled_date));
  v_replay := public.check_idempotency_intent(p_idempotency_key, 'create_followup_delivery', v_actor, v_fingerprint);
  IF v_replay IS NOT NULL AND jsonb_typeof(v_replay -> 'result') IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'IDEMPOTENCY_RESULT_INVALID';
  END IF;
  v_result := public._create_followup_delivery_replay_impl_20261015(p_original_delivery_id, p_scheduled_date, p_performed_by, p_idempotency_key);
  IF v_replay IS NULL THEN
    PERFORM public._bind_replay_receipt_20261015(p_idempotency_key, 'create_followup_delivery', v_fingerprint);
  END IF;
  RETURN v_result;
END;
$function$;

-- Preserve the existing execute surface; this migration changes only the role gate.
REVOKE ALL ON FUNCTION public.create_followup_delivery(uuid, date, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_followup_delivery(uuid, date, uuid, text) TO authenticated, service_role;

DO $postflight$
DECLARE
  v_function oid := to_regprocedure('public.create_followup_delivery(uuid,date,uuid,text)');
  v_security_definer boolean;
  v_search_path text[];
BEGIN
  IF v_function IS NULL THEN
    RAISE EXCEPTION 'POSTFLIGHT_FOLLOWUP_FUNCTION_MISSING';
  END IF;
  SELECT prosecdef, proconfig INTO v_security_definer, v_search_path
    FROM pg_catalog.pg_proc WHERE oid = v_function;
  IF v_security_definer IS DISTINCT FROM true
    OR NOT COALESCE(v_search_path @> ARRAY['search_path=public, pg_temp'], false)
  THEN
    RAISE EXCEPTION 'POSTFLIGHT_FOLLOWUP_SECURITY_METADATA_CHANGED';
  END IF;
  IF NOT has_function_privilege('authenticated', 'public.create_followup_delivery(uuid,date,uuid,text)', 'EXECUTE')
    OR has_function_privilege('anon', 'public.create_followup_delivery(uuid,date,uuid,text)', 'EXECUTE')
  THEN
    RAISE EXCEPTION 'POSTFLIGHT_FOLLOWUP_GRANTS_CHANGED';
  END IF;
END;
$postflight$;
