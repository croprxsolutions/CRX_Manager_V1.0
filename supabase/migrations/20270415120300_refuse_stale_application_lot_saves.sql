-- STATUS: NOT APPLIED
-- Rollout: apply the database first and deploy the frontend right after. Until each
-- device reloads the new app (an installed app keeps its old screen until reloaded),
-- new writes from old screens receive STOCK_VERSION_REQUIRED or LOTS_VERSION_REQUIRED.
-- A frontend deployed before this migration cannot save until it is applied.
-- Matching receipts still replay.
-- #2951: Compare the lot version read by the editor before replacing its rows.
-- The version is the ordered list of lot IDs and receiving links. A replace
-- creates new IDs, and deleting a receipt can change a link even without a save.

DROP FUNCTION public.set_application_record_lots(uuid, jsonb, uuid, text);

CREATE FUNCTION public.set_application_record_lots(
  p_application_record_id uuid,
  p_lots jsonb,
  p_performed_by uuid,
  p_idempotency_key text DEFAULT NULL,
  p_expected_lots_version jsonb DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_request jsonb;
  v_fingerprint text;
  v_replay jsonb;
  v_current_version jsonb;
  v_result jsonb;
BEGIN
  IF p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED: set_application_record_lots requires p_idempotency_key' USING ERRCODE = '22023';
  END IF;
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF p_performed_by IS NOT NULL AND p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH';
  END IF;
  IF NOT (public.is_admin() OR public.is_sales_rep()) THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE: admin or sales role required to set application record lots';
  END IF;

  PERFORM 1 FROM public.application_records WHERE id = p_application_record_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'APPLICATION_RECORD_NOT_FOUND: %', p_application_record_id;
  END IF;
  v_request := jsonb_build_object('actor_id', v_actor, 'p_application_record_id', p_application_record_id, 'p_lots', p_lots);
  IF p_expected_lots_version IS NOT NULL THEN
    v_request := v_request || jsonb_build_object('expected_lots_version', p_expected_lots_version);
  END IF;
  v_fingerprint := public._replay_fingerprint_20261015(v_request);
  v_replay := public.check_idempotency_intent(p_idempotency_key, 'set_application_record_lots', v_actor, v_fingerprint);
  IF v_replay IS NOT NULL THEN
    IF jsonb_typeof(v_replay -> 'result') IS DISTINCT FROM 'object' THEN
      RAISE EXCEPTION 'IDEMPOTENCY_RESULT_INVALID';
    END IF;
    RETURN v_replay -> 'result';
  END IF;
  IF p_expected_lots_version IS NULL THEN
    RAISE EXCEPTION 'LOTS_VERSION_REQUIRED: Reload the page to review the current lots before saving.';
  END IF;
  IF p_lots IS NULL OR jsonb_typeof(p_lots) <> 'array' THEN
    RAISE EXCEPTION 'INVALID_LOTS_PAYLOAD: p_lots must be a JSON array';
  END IF;

  -- A receipt deletion locks the receipt first, then clears its lot links.
  -- Take submitted receipt locks in that same order before locking the lot rows.
  PERFORM 1 FROM public.receiving_records r
   WHERE r.id IN (
     SELECT NULLIF(lot->>'source_receiving_record_id', '')::uuid
     FROM jsonb_array_elements(p_lots) AS input(lot)
   )
   ORDER BY r.id FOR KEY SHARE;

  SELECT COALESCE(jsonb_agg(jsonb_build_array(l.id, l.source_receiving_record_id) ORDER BY l.id), '[]'::jsonb)
    INTO v_current_version
    FROM (
      SELECT id, source_receiving_record_id
        FROM public.application_record_lots
       WHERE application_record_id = p_application_record_id
       ORDER BY id FOR UPDATE
    ) l;
  IF v_current_version IS DISTINCT FROM p_expected_lots_version THEN
    RAISE EXCEPTION 'LOTS_CHANGED: Someone changed the lots since you opened this record. Review the latest lots before saving.';
  END IF;

  v_result := public._set_application_record_lots_replay_impl_20261015(
    p_application_record_id, p_lots, p_performed_by, p_idempotency_key
  );
  PERFORM public._bind_replay_receipt_20261015(p_idempotency_key, 'set_application_record_lots', v_fingerprint);
  RETURN v_result;
END;
$function$;

ALTER FUNCTION public.set_application_record_lots(uuid, jsonb, uuid, text, jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.set_application_record_lots(uuid, jsonb, uuid, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_application_record_lots(uuid, jsonb, uuid, text, jsonb) TO authenticated, service_role;
